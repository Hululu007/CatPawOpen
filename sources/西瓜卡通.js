import axios from "axios";
import { load } from "cheerio";
var WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
var MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://xgcartoon.com" } };
var CLASSIFY_LIMIT = 36;
var CLASSES = [{ type_id: "today", type_name: "每日更新" }, { type_id: "all", type_name: "全部" }, ...[["rexue", "热血"], ["gaoxiao", "搞笑"], ["qihuan", "奇幻"], ["lianai", "恋爱"], ["maoxian", "冒险"], ["xuanyi", "悬疑"], ["xuanhuan", "玄幻"], ["kehuan", "科幻"], ["chuanyue", "穿越"], ["dongzuo", "动作"], ["shaonian", "少年"], ["shaonv", "少女"], ["richang", "日常"], ["zhiyu", "治愈"], ["yishijie", "异世界"]].map(([type_id, type_name]) => ({ type_id, type_name }))];
function cards(html, base, mode = "classify") {
  const $ = load(html), list = [];
  const selector = mode === "today" ? ".hot-search.today .hot-search__content a[href]" : mode === "search" ? ".container.search .topic-list a.topic-list-item" : "#classify .topic-list a.topic-list-item";
  $(selector).each((_, node) => {
    const element = $(node), id = (element.attr("href") || "").match(/^\/detail\/([^/?#]+)/)?.[1];
    const title = element.find(".h3, .hot-search-item__keyword").first().clone();
    title.children("em").remove();
    const name = text(title.text() || element.attr("title") || element.find("amp-img, img").attr("alt"));
    if (!id || !element.find("amp-img, img").length) return;
    let cover = picture(element, base);
    if (mode === "today" && cover.startsWith("https://static-a.xgcartoon.com/cover/")) {
      const url = new URL(cover);
      if (url.searchParams.get("w") === "40" && url.searchParams.get("h") === "58") {
        url.searchParams.set("w", "240");
        url.searchParams.set("h", "348");
        url.searchParams.set("q", "90");
        cover = url.href;
      }
    }
    list.push({ vod_id: id, vod_name: name, vod_pic: cover, vod_remarks: text(element.find("em").text()) });
  });
  return uniqueItems(list);
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://xgcartoon.com"], MOBILE_UA);
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const response = await client.get("/today");
      return { class: CLASSES, filters: {}, list: cards(response.text, response.base, "today") };
    },
    category: async (request) => {
      const type = String(request.body?.id || "today"), page = pageNumber(request.body?.page);
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, CLASSIFY_LIMIT);
      if (type === "today" && page > 1) return { list: [], page, pagecount: 1, limit: 40, total: 0 };
      const query = new URLSearchParams();
      if (type !== "today" && type !== "all") query.set("type", type);
      if (page > 1) query.set("page", String(page));
      const response = await client.get((type === "today" ? "/today" : "/classify") + (query.size ? "?" + query : ""));
      const list = cards(response.text, response.base, type === "today" ? "today" : "classify");
      return type === "today" ? { list, page, pagecount: 1, limit: Math.max(list.length, 1), total: list.length } : paginate(list, page, CLASSIFY_LIMIT);
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 20);
      if (page > 1) return { list: [], page, pagecount: 1, limit: 100, total: 0 };
      const response = await client.get("/search?q=" + encodeURIComponent(wd));
      const list = cards(response.text, response.base, "search");
      return { list, page, pagecount: 1, limit: Math.max(list.length, 20), total: list.length };
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
        const response = await client.get("/detail/" + id), $ = load(response.text);
        const name = $("title").text().match(/《([^》]+)》/)?.[1] || text($("h1").first().text());
        if (!name) continue;
        const seen = new Set(), labels = new Map(), episodes = [];
        const chapters = $('a.chapter-box[href*="page_direct"]');
        const links = chapters.length ? chapters : $('a[href*="page_direct"]');
        links.each((_, node) => {
          const element = $(node);
          const url = absoluteUrl(element.attr("href"), response.base), chapter = url ? new URL(url).searchParams.get("chapter_id") : "";
          const label = text(element.text());
          if (!chapter || !label || label === "播放" || seen.has(chapter)) return;
          seen.add(chapter);
          const count = (labels.get(label) || 0) + 1;
          labels.set(label, count);
          episodes.push({ name: count === 1 ? label : label + "（" + count + "）", id: { chapter, cartoon: id } });
        });
        episodes.sort((a, b) => Number(a.name.match(/\d+/)?.[0] || 9999) - Number(b.name.match(/\d+/)?.[0] || 9999));
        list.push({ vod_id: id, vod_name: name, vod_pic: absoluteUrl($("meta[property=og:image]").attr("content"), response.base), vod_content: $("meta[name=description]").attr("content") || "", ...playFields([{ name: "西瓜卡通", episodes }]) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), meta = decodeId(raw), chapter = meta?.chapter || raw;
      if (!/^[A-Za-z0-9_-]+$/.test(chapter)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const response = await client.get("/user/amp/content_pframe_url?chapter_id=" + encodeURIComponent(chapter) + "&level=high&expires=3600");
      const vid = response.text.match(/vid=([0-9a-f-]{36})/i)?.[1];
      const header = { ...client.header(response.base), Referer: "https://pframe.xgcartoon.com/" };
      if (!vid) return { parse: 1, url: response.url, header };
      let variant = "1280x720";
      try {
        const info = json((await client.external("https://xgct-video.bzcdn.net/" + vid + "/video_info.json", { headers: header })).data);
        const resolutions = Array.isArray(info.availableResolutions) ? info.availableResolutions.join(",") : String(info.availableResolutions || "");
        if (!/720p|1280x720/.test(resolutions)) variant = /480p|854x480/.test(resolutions) ? "854x480" : "640x360";
      } catch {
      }
      return playResult("https://xgct-video.bzcdn.net/" + vid + "/" + variant + "/video.m3u8", header);
    }
  };
  return { meta: { key: "xgcartoon", name: "西瓜卡通", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider
};
