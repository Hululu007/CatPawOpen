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
  const send = async (url, options2 = {}, base = configured()[0]) => {
    const origin = new URL(url).origin, sameSite = origin === new URL(base).origin;
    const cookies = sameSite ? jars.get(origin) : void 0;
    const cookie = cookies ? [...cookies].map(([key, value]) => key + "=" + value).join("; ") : "";
    const response = await http.request({
      url,
      method: options2.method || "GET",
      timeout: 12e3,
      maxRedirects: 5,
      responseType: "text",
      transformResponse: [(value) => value],
      maxContentLength: 5 * 1024 * 1024,
      validateStatus: () => true,
      ...options2,
      headers: { ...header(base), ...cookie ? { Cookie: cookie } : {}, ...options2.headers }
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
    async get(path, options2 = {}, preferred) {
      let error;
      const bases = configured();
      const candidates = preferred && bases.includes(preferred) ? [preferred, ...bases.filter((base) => base !== preferred)] : bases;
      for (let attempt = 0; attempt < 2; attempt++) {
        const base = candidates[Math.min(attempt, candidates.length - 1)];
        try {
          const result = await send(absoluteUrl(path, base + "/"), options2, base);
          active = base;
          return result;
        } catch (failure) {
          error = failure;
        }
      }
      throw error;
    },
    async external(url, options2 = {}) {
      const resolved = absoluteUrl(url);
      if (!resolved) throw new Error("外部地址无效");
      return send(resolved, options2);
    }
  };
}
async function registerWebRoutes(fastify, handlers, ctx, classes = []) {
  for (const route of ["init", "home", "category", "search", "detail", "play"]) {
    fastify.post("/" + route, async (request) => {
      try {
        return await handlers[route](request);
      } catch (error) {
        const message = /^(?:上游|站点|播放|详情|未找到|外部)/.test(error.message) && !/https?:|token|cookie/i.test(error.message) ? error.message.slice(0, 80) : "上游请求失败";
        const logger = ctx.logger || console;
        logger.warn?.(route + " " + message, error.code || error.name || "Error");
        if (route === "home") return { class: classes, filters: {}, list: [], msg: message };
        if (route === "play") return { parse: 1, url: "", header: {}, msg: message };
        if (route === "init") return { msg: message };
        if (route === "detail") return { list: [], msg: message };
        return { ...paginate([], pageNumber(request.body?.page), 24), msg: message };
      }
    });
  }
}
var configSchema = {
  url: { label: "站点地址", type: "text", default: "https://www.kkys20.com" },
  imageUrl: { label: "图片站点地址", type: "text", default: "https://vres.crw279.com" }
};
var CLASSES = [{ type_id: "1", type_name: "电影" }, { type_id: "2", type_name: "连续剧" }, { type_id: "3", type_name: "动漫" }, { type_id: "4", type_name: "综艺" }, { type_id: "6", type_name: "短剧" }];
var TYPES = { 1: ["剧情", "喜剧", "动作", "爱情", "恐怖", "惊悚", "犯罪", "科幻", "悬疑", "奇幻", "冒险", "战争", "历史", "动画"], 2: ["剧情", "爱情", "喜剧", "犯罪", "悬疑", "古装", "动作", "家庭", "奇幻", "美剧", "韩剧"], 3: ["动态漫画", "剧情", "动画", "喜剧", "冒险", "动作", "奇幻", "科幻", "儿童", "热血", "校园", "Anime"], 4: ["纪录", "真人秀", "脱口秀", "剧情", "历史", "喜剧", "传记", "相声", "节目", "歌舞"], 6: ["霸道总裁", "屌丝逆袭", "赘婿系列", "重生系列", "穿越短剧", "逆袭", "甜宠", "虐恋", "穿越", "重生", "剧情", "爱情"] };
var options = (values) => [{ n: "全部", v: "" }, ...values.map((value) => ({ n: value, v: value }))];
var years = [...Array.from({ length: 7 }, (_, index) => String(2026 - index)), "2010_2019", "2000_2009", "1990_1999", "1980_1989", "0_1979"];
function filtersFor(type) {
  const filters = [{ key: "type", name: "", init: "", value: options(TYPES[type] || []) }];
  if (type !== "6") filters.push(
    { key: "area", name: "", init: "", value: options(["中国大陆", "中国香港", "中国台湾", "美国", "日本", "韩国", "英国", "法国", "德国", "印度", "泰国", "其他"]) },
    { key: "lang", name: "", init: "", value: options(["国语", "粤语", "英语", "日语", "韩语", "法语", "其他"]) },
    { key: "year", name: "", init: "", value: options(years) }
  );
  filters.push({ key: "sort", name: "", init: "3", value: [{ n: "综合", v: "1" }, { n: "最新", v: "2" }, { n: "最热", v: "3" }, ...type === "6" ? [] : [{ n: "评分", v: "4" }]] });
  return filters;
}
function parseCards(html, base, imageBase) {
  const $ = load(html), list = [];
  $("a.v-item, a.search-result-item").each((_, node) => {
    const element = $(node), id = (element.attr("href") || "").match(/\/detail\/(\d+)\.html/)?.[1];
    const title = element.find(".v-item-title, .title").filter((_2, child) => !/display\s*:\s*none/i.test($(child).attr("style") || "") && !$(child).is("[hidden]")).first();
    const name = text(title.text() || element.attr("title"));
    list.push({ vod_id: id || "", vod_name: name, vod_pic: picture(element, imageBase || base), vod_remarks: text(element.find(".v-item-bottom").text()) });
  });
  return uniqueItems(list);
}
function parseDetail(html, id, base, imageBase) {
  const $ = load(html), titleParts = $(".detail-title strong").map((_, node) => text($(node).text())).get().filter(Boolean);
  const name = titleParts[1] || titleParts[0] || text($(".detail-title").first().text());
  if (!name) throw new Error("未找到影片");
  const rows = {};
  $(".detail-info-row-side").each((_, node) => {
    rows[text($(node).text()).replace(/[:：]$/, "")] = text($(node).siblings(".detail-info-row-main").text());
  });
  const tags = $(".detail-tags-item").map((_, node) => text($(node).text())).get();
  const names = $(".source-item-label").map((_, node) => text($(node).text())).get();
  const lines = $(".episode-list").map((index, node) => ({ name: names[index] || "线路" + (index + 1), episodes: $(node).find("a[href]").map((_, link) => ({ name: text($(link).text()), id: { path: $(link).attr("href") } })).get().filter((episode) => /^\/play\//.test(episode.id.path)) })).get();
  return { vod_id: id, vod_name: name, vod_pic: picture($(".detail-pic").first(), imageBase || base), vod_content: text($(".detail-desc").text()), vod_actor: rows["演员"] || "", vod_director: rows["导演"] || "", vod_year: (rows["首映"] || tags.join(" ")).match(/(?:19|20)\d{2}/)?.[0] || "", vod_area: tags[1] || "", vod_class: tags.slice(2).join("/"), vod_remarks: rows["备注"] || "", ...playFields(lines) };
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://www.kkys20.com"]);
  const imageBase = () => absoluteUrl(ctx.config?.imageUrl || configSchema.imageUrl.default);
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const response = await client.get("/show/1-----3-1.html");
      return { class: CLASSES, filters: Object.fromEntries(CLASSES.map((item) => [item.type_id, filtersFor(item.type_id)])), list: parseCards(response.text, response.base, imageBase()).slice(0, 36) };
    },
    category: async (request) => {
      const body = request.body || {}, page = pageNumber(body.page), type = String(body.id || "1");
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, 18);
      const selected = body.filters || {}, values = {};
      for (const filter of filtersFor(type)) values[filter.key] = filter.value.some((option) => option.v === String(selected[filter.key] || "")) ? String(selected[filter.key] || "") : "";
      const parts = [type, values.type, values.area, values.lang, values.year, values.sort || "3", page];
      const response = await client.get("/show/" + parts.map((value) => encodeURIComponent(value || "")).join("-") + ".html");
      return paginate(parseCards(response.text, response.base, imageBase()), page, 18);
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 18);
      const path = "/search?k=" + encodeURIComponent(wd);
      let response = await client.get(path);
      const token = load(response.text)("input[name=t]").attr("value");
      if (token) response = await client.get(path + "&t=" + encodeURIComponent(token) + (page > 1 ? "&page=" + page : ""), {}, response.base);
      return paginate(parseCards(response.text, response.base, imageBase()), page, 18);
    },
    detail: async (request) => {
      const list = [];
      for (const rawId of ids(request.body?.id)) {
        const id = rawId.match(/^(?:\/detail\/)?(\d+)(?:\.html)?$/)?.[1];
        if (!id) continue;
        const response = await client.get("/detail/" + id + ".html");
        list.push(parseDetail(response.text, id, response.base, imageBase()));
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), meta = decodeId(raw);
      const path = meta?.path || raw;
      if (!/^\/play\/[A-Za-z0-9_-]+\.html(?:\?[^#]*)?$/.test(path)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const response = await client.get(path);
      const match = response.text.match(/playSource\s*=\s*\{[\s\S]{0,1500}?\bsrc\s*:\s*[\x22']([^\x22']+)[\x22']/) || response.text.match(/(https?:\/\/[^\s\x22'<>]+\.(?:m3u8|mp4)(?:[^\s\x22'<>]*))/i);
      const url = absoluteUrl(match?.[1], response.base + "/");
      const header = { ...client.header(response.base), Origin: response.base };
      if (!url) return { parse: 1, url: response.url, header };
      if (!isMediaUrl(url)) {
        try {
          const media = await client.external(url, { headers: { ...header, Range: "bytes=0-2047" }, maxContentLength: 1024 * 1024 });
          if (media.text.trim().startsWith("#EXTM3U")) return playResult(url, header, "hls");
        } catch {
        }
      }
      return playResult(url, header);
    }
  };
  return { meta: { key: "keke", name: "可可影视", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider
};
