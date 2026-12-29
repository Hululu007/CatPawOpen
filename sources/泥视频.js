import axios from "axios";
import { load } from "cheerio";
var WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
function absoluteUrl(value, base) {
  try {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const url = new URL(raw, base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}
function text(value) {
  return load("<div>" + String(value || "") + "</div>")("div").text().replace(/\s+/g, " ").trim();
}
var cleanName = (value) => text(value).replace(/\$/g, "＄").replace(/#/g, "＃");
var pageNumber = (value) => Math.max(1, Math.min(1e4, Number.parseInt(value, 10) || 1));
var ids = (value) => (Array.isArray(value) ? value : String(value || "").split(",")).map(String).filter(Boolean).slice(0, 10);
var array = (value) => Array.isArray(value) ? value : [];
var encodeId = (value) => "wa_" + Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
function decodeId(value) {
  try {
    return String(value).startsWith("wa_") ? JSON.parse(Buffer.from(String(value).slice(3), "base64url").toString("utf8")) : null;
  } catch {
    return null;
  }
}
function isMediaUrl(value, hint = "") {
  const url = absoluteUrl(value);
  if (!url || /\.(?:html?|php|jpe?g|png|gif|webp|svg)(?:[?#]|$)/i.test(url)) return false;
  return /\.(?:m3u8|mp4|mkv|webm|flv|mpd|m4v|mov|ts)(?:[?#]|$)/i.test(url) || /^(?:hls|m3u8|mp4|video\/|application\/vnd\.apple)/i.test(hint);
}
function playResult(url, header, hint = "") {
  const resolved = absoluteUrl(url);
  return { parse: isMediaUrl(resolved, hint) ? 0 : 1, url: resolved, header, ...hint ? { format: hint } : {} };
}
function playFields(lines) {
  const usable = array(lines).map((line, index) => ({
    name: cleanName(line.name || "线路" + (index + 1)),
    episodes: array(line.episodes).filter((episode) => episode.id).map((episode, number) => cleanName(episode.name || "第" + (number + 1) + "集") + "$" + encodeId(episode.id))
  })).filter((line) => line.episodes.length);
  return { vod_play_from: usable.map((line) => line.name).join("$$$"), vod_play_url: usable.map((line) => line.episodes.join("#")).join("$$$") };
}
function picture(element, base) {
  const direct = element.attr("data-bg") || element.attr("data-original");
  if (direct && !/logo_placeholder|data:image/i.test(direct)) return absoluteUrl(direct, base);
  const images = element.is("img, amp-img") ? element.toArray() : element.find("img, amp-img").toArray();
  for (const node of images) {
    const attributes = node.attribs || {};
    if (attributes.id === "noneCoverImg" || /display\s*:\s*none/i.test(attributes.style || "")) continue;
    const value = attributes["data-original"] || attributes["data-src"] || attributes.src;
    if (value && !/logo_placeholder|data:image/i.test(value)) return absoluteUrl(value, base);
  }
  return "";
}
function paginate(list, page, limit = 24, pagecount) {
  const count = Number.isFinite(pagecount) && pagecount > 0 ? Math.max(page, pagecount) : list.length >= limit ? page + 1 : page;
  return { list, page, pagecount: count, limit, total: 0 };
}
function uniqueItems(list) {
  const seen = new Set();
  return list.filter((item) => item.vod_id && item.vod_name && !seen.has(item.vod_id) && seen.add(item.vod_id));
}
function json(data) {
  if (data && typeof data === "object" && !Buffer.isBuffer(data)) return data;
  try {
    return JSON.parse(String(data || ""));
  } catch {
    throw new Error("上游 JSON 格式异常");
  }
}
function normalizeText(data) {
  if (data && typeof data.pipe === "function") return "";
  const value = Buffer.isBuffer(data) ? data.toString("utf8") : typeof data === "string" ? data : JSON.stringify(data || "");
  if (value.trim().charCodeAt(0) === 34) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
    }
  }
  return value;
}
function createWebClient(ctx, defaults, userAgent = WEB_UA) {
  const http = ctx.http?.axios || axios;
  let active = "", scope = "", jars = new Map();
  const configured = () => {
    const raw = ctx.config?.urls || ctx.config?.url;
    const values = Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? raw.split(/[\s,]+/) : defaults;
    const bases = [...new Set(values.map((value) => absoluteUrl(value)).filter(Boolean).map((value) => value.replace(/\/+$/, "")))];
    if (!bases.length) throw new Error("站点地址无效");
    const nextScope = bases.join("|");
    if (nextScope !== scope) {
      scope = nextScope;
      active = "";
      jars = new Map();
    }
    return active ? [active, ...bases.filter((base) => base !== active)] : bases;
  };
  const header = (base = configured()[0]) => ({ "User-Agent": userAgent, Referer: base + "/", "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" });
  const send = async (url, options = {}, base = configured()[0]) => {
    const origin = new URL(url).origin, sameSite = origin === new URL(base).origin;
    const cookies = sameSite ? jars.get(origin) : void 0;
    const cookie = cookies ? [...cookies].map(([key, value]) => key + "=" + value).join("; ") : "";
    const response = await http.request({
      url,
      method: options.method || "GET",
      timeout: 12e3,
      maxRedirects: 5,
      responseType: "text",
      transformResponse: [(value) => value],
      maxContentLength: 5 * 1024 * 1024,
      validateStatus: () => true,
      ...options,
      headers: { ...header(base), ...cookie ? { Cookie: cookie } : {}, ...options.headers }
    });
    if (response.status < 200 || response.status >= 300) throw new Error("上游 HTTP " + response.status);
    if (sameSite) {
      const jar = cookies || new Map();
      for (const item of array(response.headers?.["set-cookie"])) {
        const pair = String(item).split(";")[0], separator = pair.indexOf("=");
        if (separator > 0) jar.set(pair.slice(0, separator), pair.slice(separator + 1));
      }
      if (jar.size) jars.set(origin, jar);
    }
    const redirected = response.request?.res?.responseUrl || response.request?.responseURL || response.request?._redirectable?._currentUrl;
    return { data: response.data, text: normalizeText(response.data), headers: response.headers || {}, base, url: absoluteUrl(redirected) || url };
  };
  return {
    header,
    bases: configured,
    get base() {
      return configured()[0];
    },
    get scope() {
      configured();
      return scope;
    },
    async get(path, options = {}, preferred) {
      let error;
      const bases = configured();
      const candidates = preferred && bases.includes(preferred) ? [preferred, ...bases.filter((base) => base !== preferred)] : bases;
      for (let attempt = 0; attempt < 2; attempt++) {
        const base = candidates[Math.min(attempt, candidates.length - 1)];
        try {
          const result = await send(absoluteUrl(path, base + "/"), options, base);
          active = base;
          return result;
        } catch (failure) {
          error = failure;
        }
      }
      throw error;
    },
    async external(url, options = {}) {
      const resolved = absoluteUrl(url);
      if (!resolved) throw new Error("外部地址无效");
      return send(resolved, options);
    }
  };
}
async function registerWebRoutes(fastify, handlers, ctx, classes2 = []) {
  for (const route of ["init", "home", "category", "search", "detail", "play"]) {
    fastify.post("/" + route, async (request) => {
      try {
        return await handlers[route](request);
      } catch (error) {
        const message = /^(?:上游|站点|播放|详情|未找到|外部)/.test(error.message) && !/https?:|token|cookie/i.test(error.message) ? error.message.slice(0, 80) : "上游请求失败";
        const logger = ctx.logger || console;
        logger.warn?.(route + " " + message, error.code || error.name || "Error");
        if (route === "home") return { class: classes2, filters: {}, list: [], msg: message };
        if (route === "play") return { parse: 1, url: "", header: {}, msg: message };
        if (route === "init") return { msg: message };
        if (route === "detail") return { list: [], msg: message };
        return { ...paginate([], pageNumber(request.body?.page), 24), msg: message };
      }
    });
  }
}
var configSchema = { url: { label: "站点地址", type: "text", default: "https://www.nivod.cc" } };
var classes = [
  { type_id: "movie", type_name: "电影" },
  { type_id: "tv", type_name: "电视剧" },
  { type_id: "show", type_name: "综艺" },
  { type_id: "anime", type_name: "动漫" }
];
var regions = { cn: "大陆", hk: "香港", tw: "台湾", jp: "日本", kr: "韩国", west: "欧美", th: "泰国", "sg-my": "新马", other: "其它" };
var genres = {
  movie: "冒险:mao-xian 剧情:ju-qing 动作:dong-zuo 同性:tong-xing 喜剧:xi-ju 奇幻:qi-huan 恐怖:kong-bu 悬疑:xuan-yi 惊悚:jing-song 战争:zhan-zheng 歌舞:ge-wu 灾难:zai-nan 爱情:ai-qing 犯罪:fan-zui 科幻:ke-huan",
  tv: "剧情:ju-qing 动作:dong-zuo 历史:li-shi 历险:mao-xian 古装:gu-zhuang 同性:tong-xing 喜剧:xi-ju 奇幻:qi-huan 家庭:jia-ting 悬疑:xuan-yi 惊悚:jing-song 战争:zhan-zheng 武侠:wu-xia 爱情:ai-qing 科幻:ke-huan 罪案:zui-an",
  show: "搞笑:gao-xiao 音乐:yin-yue 真人秀:zhen-ren-xiu 脱口秀:tuo-kou-xiu",
  anime: "冒险:mao-xian 动画电影:movie 推理:tui-li 校园:xiao-yuan 治愈:zhi-yu 泡面:pao-mian 热血:re-xue 科幻:ke-huan 魔幻:mo-huan"
};
var group = (key, name, options) => ({ key, name, init: "", value: [{ n: "全部", v: "" }, ...options] });
var filters = Object.fromEntries(classes.map(({ type_id: id }) => {
  const areas = { show: ["cn", "kr", "west", "other"], anime: ["cn", "jp", "west"] }[id] || Object.keys(regions);
  const year = (new Date()).getFullYear();
  const years = Array.from({ length: year - 2014 }, (_, i) => ({ n: String(year - i), v: String(year - i) }));
  return [id, [
    group("region", "地区", areas.map((v) => ({ n: regions[v], v }))),
    group("showtype", "类型", genres[id].split(" ").map((entry) => {
      const [n, v] = entry.split(":");
      return { n, v };
    })),
    group("year", "年份", [...years, { n: "更早", v: "lt__2015" }])
  ]];
}));
function cards(html, url) {
  const $ = load(html);
  return uniqueItems($(".qy-mod-li").map((_, node) => {
    const row = $(node), link = row.find('a[href^="/voddetail/"]').first();
    const id = link.attr("href")?.match(/^\/voddetail\/(\d+)/)?.[1];
    const title = row.find(".link-txt").first();
    const background = row.find('[style*="background-image"]').attr("style")?.match(/url\(['"]?([^'")]+)/)?.[1];
    return {
      vod_id: id,
      vod_name: title.attr("title") || title.text().trim() || row.find("img").first().attr("alt"),
      vod_pic: picture(row, url) || absoluteUrl(background, url),
      vod_remarks: row.find(".qy-mod-label").first().text().trim()
    };
  }).get());
}
function episodes($, id) {
  const items = new Map();
  let film = false;
  $('a[href^="/vodplay/"]').each((_, node) => {
    const link = $(node), name = link.find(".item").text().trim();
    const match = link.attr("href").match(/^\/vodplay\/(\d+)\/(v|ep\d+)(?:[?#]|$)/);
    if (!match || match[1] !== id) return;
    if (match[2] === "v") film = true;
    else if (name) items.set(Number(match[2].slice(2)), { name, id: id + "-" + match[2] });
  });
  if (items.size) return [...items].sort(([a], [b]) => a - b).map(([, item]) => item);
  if (!film) return [];
  return [{ name: /预告/.test($("#updateTxt").text()) ? "预告片" : "正片", id }];
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, [configSchema.url.default]);
  async function listing(path, params, page, limit) {
    const { text: text2, url } = await client.get(path + "?" + new URLSearchParams({ ...params, page }));
    return paginate(cards(text2, url), page, limit);
  }
  const handlers = {
    init: async () => ({}),
    async home() {
      const { text: text2, url } = await client.get("/");
      return { class: classes, filters, list: cards(text2, url).slice(0, 60) };
    },
    category({ body }) {
      const page = pageNumber(body.page), id = body.id;
      if (!Object.hasOwn(filters, id)) return paginate([], page, 48);
      const params = { channel: id };
      for (const { key, value } of filters[id]) {
        const selected = body.filters?.[key];
        if (selected && value.some((item) => item.v === selected)) params[key] = selected;
      }
      return listing("/filter.html", params, page, 48);
    },
    search({ body }) {
      const page = pageNumber(body.page), keyword = String(body.wd || "").trim();
      return keyword ? listing("/search.html", { keyword }, page, 48) : paginate([], page, 48);
    },
    async detail({ body }) {
      const list = [];
      for (const id of ids(body.id).filter((id2) => /^\d+$/.test(id2))) {
        const { text: text2, url } = await client.get("/voddetail/" + id), $ = load(text2);
        const title = $(".right-title").first().text().trim() || $("title").text().split("_在线观看")[0].trim();
        if (!title) continue;
        list.push({
          vod_id: id,
          vod_name: title,
          vod_pic: picture($(".left-img"), url) || absoluteUrl("/imgs/" + id + ".jpg", url),
          vod_year: $("#postYear").text().trim(),
          vod_area: $("#region").text().trim(),
          vod_lang: $("#langName").text().trim(),
          vod_actor: $("#actors").text().trim(),
          vod_director: $("#director").text().trim(),
          type_name: $("#types-label").text().trim(),
          vod_remarks: $("#updateTxt").text().trim(),
          vod_content: $("#show-desc").text().trim() || $("meta[name=description]").attr("content") || "",
          ...playFields([{ name: "泥视频", episodes: episodes($, id) }])
        });
      }
      return { list };
    },
    async play({ body }) {
      const id = decodeId(body.id);
      if (typeof id !== "string" || !/^\d+(?:-ep\d+)?$/.test(id)) throw new Error("播放参数无效");
      const { data } = await client.get("/xhr_playinfo/" + id);
      const sources = array(json(data)?.pdatas).filter((item) => isMediaUrl(item?.playurl));
      const main = sources.filter((item) => !/预告|花絮|抢先|\bTC/i.test(item.name));
      const urls = [...new Set((main.length ? main : sources).map((item) => item.playurl))];
      if (!urls.length) throw new Error("未找到视频直链");
      const header = client.header();
      const selected = await Promise.any(urls.slice(0, 4).map(async (url) => {
        const mp4 = /\.mp4(?:[?#]|$)/i.test(url);
        const res = await client.external(url, {
          headers: mp4 ? { ...header, Range: "bytes=0-4095" } : header,
          timeout: 4e3,
          maxContentLength: 1024 * 1024,
          responseType: "arraybuffer"
        });
        if (mp4 ? res.text.slice(4, 8) === "ftyp" : res.text.trimStart().startsWith("#EXTM3U")) return url;
        throw new Error("播放响应无效");
      })).catch(() => "");
      if (!selected) throw new Error("播放线路均不可用");
      return playResult(selected, header);
    }
  };
  return { meta: { key: "nivod", name: "泥视频", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, classes) };
}
export {
  configSchema,
  createSpider
};
