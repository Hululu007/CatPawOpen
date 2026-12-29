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
var configSchema = { urls: { label: "站点地址（每行一个）", type: "text", default: "https://jisuzhuiju.com\nhttps://www.jisuzhuiju.com" } };
var classes = ["电视剧", "电影", "动漫", "综艺", "短剧"].map((type_name, i) => ({ type_id: String(i + 1), type_name }));
var types = [
  "剧情:7 古装:9 战争:10 谍战:11 爱情:12 罪案:13 悬疑:14 家庭:15 军旅:16 喜剧:17 都市:18 武侠:19 言情:20 偶像:21 青春:22 农村:23 穿越:24 奇幻:25 历史:26 年代:27 科幻:28 生活:29 励志:31 婚姻:32 警匪:33 犯罪:34 推理:35 商战:36 宫廷:37 仙侠:38 神话:39 动作:40 复仇:41 惊悚:42",
  "动作:43 喜剧:44 爱情:45 科幻:46 恐怖:47 剧情:48 战争:49 犯罪:50 惊悚:51 冒险:52 悬疑:53 动画:54 武侠:55 古装:56 历史:57 传记:58 纪录片:59",
  "热血:60 恋爱:61 校园:62 搞笑:63 机甲:64 神魔:65 竞技:66 冒险:67 治愈:68 百合:69 萝莉:70 后宫:71 励志:72 泡面番:73 国产动漫:74 日本动漫:75 欧美动漫:76",
  "选秀:77 情感:78 访谈:79 播报:80 旅游:81 音乐:82 美食:83 纪实:84 曲艺:85 游戏:86 亲子:87 职场:88 脱口秀:89 真人秀:90 晚会:91"
];
var year = (new Date()).getFullYear();
var years = Array.from({ length: year - 2017 }, (_, i) => year - i).join(" ");
function group(key, name, items) {
  const options = items.split(" ").map((item) => {
    const [n, v = n] = item.split(":");
    return { n, v };
  });
  if (key !== "sort") options.unshift({ n: "全部", v: "" });
  return { key, name, init: options[0].v, value: options };
}
var filters = Object.fromEntries(classes.map(({ type_id }, i) => [type_id, [
  group("sort", "排序", "热度排序:hot 上映时间:time 评分排序:score"),
  ...types[i] ? [group("type", "类型", types[i])] : [],
  group("area", "地区", "大陆 香港 台湾 韩国 日本 美国 泰国 法国 英国 德国 印度 其他"),
  group("year", "年份", years + " 其他:-1")
]]));
function cards($, base, search = false) {
  return uniqueItems($(search ? ".search-item" : ".vod-card").map((_, node) => {
    const row = $(node);
    const href = row.closest("a[href]").attr("href") || row.find('a[href^="/detail/"]').first().attr("href");
    return {
      vod_id: href?.match(/^\/detail\/(\d+)\.html$/)?.[1],
      vod_name: row.find(".vod-title, .search-item-title").first().text().trim(),
      vod_pic: picture(row, base),
      vod_remarks: row.find(".vod-badge-episodes, .search-item-type, .vod-subtitle").first().text().trim()
    };
  }).get());
}
function linesFor($, id) {
  const tabs = $(".source-tab");
  const lines = $(".source-panel").map((index, panel) => {
    const tab = tabs.filter((_, el) => $(el).attr("data-target") === panel.attribs.id).first();
    const name = tab.text().trim() || tabs.eq(index).text().trim();
    const episodes = $(panel).find("a.episode-btn[href]").map((_, el) => {
      const match = $(el).attr("href").match(/^\/vodplay\/(\d+)-(\w+)-(\d+)\.html$/);
      if (match && match[1] === id) return { name: $(el).text().trim(), code: match[2] + "-" + match[3] };
    }).get();
    if (episodes.length) return { name, episodes };
  }).get();
  const rank = (line) => Number(line.episodes[0].code.startsWith("bilibili-"));
  lines.sort((a, b) => rank(a) - rank(b));
  const label = (name) => name.replace(/^(?:高清正片|HD(?:国语|中字)?版?)$/i, "正片").replace(/^第(\d+)集$/, "$1");
  const byName = new Map();
  for (const { episodes } of lines) {
    for (const { name, code } of episodes) {
      const key = label(name);
      if (!byName.has(key)) byName.set(key, new Set());
      if (key) byName.get(key).add(code);
    }
  }
  return lines.map((line) => ({ name: line.name, episodes: line.episodes.map(({ name, code }) => {
    const sameGroup = (value) => Number(/m3u8-/i.test(code) === /m3u8-/i.test(value));
    const alternatives = [...byName.get(label(name))].filter((value) => value !== code).sort((a, b) => sameGroup(a) - sameGroup(b)).slice(0, 2);
    return { name, id: { id, choices: [code, ...alternatives] } };
  }) }));
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, configSchema.urls.default.split("\n"));
  async function listing(path, params, page) {
    const { text: text2, url } = await client.get(path + "?" + new URLSearchParams({ ...params, page }));
    const $ = load(text2), list = cards($, url, path === "/search");
    const pages = $('a[href*="page="]:not(.filter-btn)').map((_, el) => Number($(el).attr("href").match(/[?&]page=(\d+)/)?.[1]) || 0).get();
    return paginate(list, page, 12, Math.max(0, ...pages));
  }
  const handlers = {
    init: async () => ({}),
    async home() {
      const { text: text2, url } = await client.get("/");
      return { class: classes, filters, list: cards(load(text2), url).slice(0, 60) };
    },
    category({ body }) {
      const page = pageNumber(body.page), channel = String(body.id);
      if (!Object.hasOwn(filters, channel)) return paginate([], page, 12);
      const params = { channel };
      for (const group2 of filters[channel]) {
        const value = body.filters?.[group2.key];
        params[group2.key] = group2.value.some((item) => item.v === value) ? value : group2.init;
      }
      return listing("/filter", params, page);
    },
    search({ body }) {
      const page = pageNumber(body.page), keyword = String(body.wd || "").trim();
      return keyword ? listing("/search", { keyword }, page) : paginate([], page, 12);
    },
    async detail({ body }) {
      const list = [];
      for (const id of ids(body.id).filter((value) => /^\d+$/.test(value))) {
        const { text: text2, url } = await client.get("/detail/" + id + ".html"), $ = load(text2);
        const name = $("h1").first().text().trim();
        if (!name) continue;
        const meta = {};
        $(".meta-item").each((_, node) => {
          const key = $(node).find(".meta-label").text().trim().replace(/[:：]$/, "");
          meta[key] = $(node).find(".meta-value").text().trim();
        });
        list.push({
          vod_id: id,
          vod_name: name,
          vod_pic: absoluteUrl($('meta[property="og:image"]').attr("content"), url),
          vod_actor: meta.主演,
          vod_director: meta.导演,
          vod_year: meta.年份,
          vod_area: meta.地区,
          vod_lang: meta.语言,
          vod_remarks: meta.备注 || meta.更新,
          vod_content: $("meta[name=description]").attr("content") || "",
          ...playFields(linesFor($, id))
        });
      }
      return { list };
    },
    async play({ body }) {
      const { id, choices } = decodeId(body.id) || {};
      if (typeof id !== "string" || !/^\d+$/.test(id) || !Array.isArray(choices)) throw new Error("播放参数无效");
      for (const code of choices.slice(0, 3)) {
        if (typeof code !== "string" || !/^\w+-\d+$/.test(code)) continue;
        const [playFrom, index] = code.split("-");
        const params = new URLSearchParams({ vodId: id, playFrom, index });
        const path = "/vodplay/" + id + "-" + code + ".html";
        try {
          const { data } = await client.external(client.base + "/api/play-url?" + params, {
            headers: { Referer: client.base + path, "X-Requested-With": "XMLHttpRequest", Accept: "application/json" },
            timeout: 3e3
          });
          const info = json(data);
          if (Number(info?.code) !== 200 || !isMediaUrl(info.url)) continue;
          const header = client.header();
          if (/\.m3u8(?:[?#]|$)/i.test(info.url)) {
            const result = await client.external(info.url, { headers: header, timeout: 4500, maxContentLength: 1024 * 1024 });
            if (!result.text.trimStart().startsWith("#EXTM3U")) continue;
          }
          return { ...playResult(info.url, header), ...code === choices[0] ? {} : { msg: "已切换至同集备用线路" } };
        } catch (error) {
          if (error.message === "上游 HTTP 429") throw new Error("播放请求过于频繁，请稍后重试");
        }
      }
      throw new Error("播放线路不可用，请尝试其他线路");
    }
  };
  return { meta: { key: "jisuzhuiju", name: "极速追剧", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, classes) };
}
export {
  configSchema,
  createSpider
};
