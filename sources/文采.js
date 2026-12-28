import { createHash, randomUUID } from "node:crypto";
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
function paginate(list, page, limit = 24, pagecount) {
  const count = Number.isFinite(pagecount) && pagecount > 0 ? Math.max(page, pagecount) : list.length >= limit ? page + 1 : page;
  return { list, page, pagecount: count, limit, total: 0 };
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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://www.sizhengxt.com" } };
var CLASSES = [{ type_id: "1", type_name: "电影" }, { type_id: "2", type_name: "电视剧" }, { type_id: "3", type_name: "综艺" }, { type_id: "4", type_name: "动漫" }];
var CLIENT_SIGN_SEED = "cb808529bae6b6be45ecfab29a4889bc";
var cleanParams = (params) => Object.fromEntries(Object.entries(params).filter(([, value]) => value !== void 0 && value !== null && String(value) !== "").map(([key, value]) => [key, String(value)]));
function signature(params, timestamp) {
  const pairs = Object.entries(cleanParams(params)).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + "=" + value).join("&");
  const md5 = createHash("md5").update((pairs ? pairs + "&" : "") + "key=" + CLIENT_SIGN_SEED + "&t=" + timestamp, "utf8").digest("hex");
  return createHash("sha1").update(md5).digest("hex");
}
function items(data) {
  return array(data).map((item) => ({ vod_id: String(item?.vodId || ""), vod_name: text(item?.vodName), vod_pic: String(item?.vodPic || ""), vod_remarks: text(item?.vodRemarks) })).filter((item) => item.vod_id && item.vod_name);
}
function pageResult(data, page, fallbackSize) {
  const limit = Number(data?.pageSize), count = Number(data?.totalPage), total = Number(data?.totalCount);
  return {
    ...paginate(items(data?.list), page, Number.isSafeInteger(limit) && limit > 0 ? limit : fallbackSize, Number.isSafeInteger(count) && count > 0 ? count : void 0),
    total: Number.isSafeInteger(total) && total >= 0 ? total : 0
  };
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://www.sizhengxt.com"]), deviceId = randomUUID();
  const api = async (path, params = {}) => {
    params = cleanParams(params);
    const query = Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&");
    const timestamp = String(Date.now());
    const response = await client.get("/api/mw-movie/anonymous/" + path + (query ? "?" + query : ""), { headers: { "client-type": "1", deviceId, t: timestamp, sign: signature(params, timestamp), Accept: "application/json, text/plain, */*" } });
    const result = json(response.data);
    if (!result || typeof result !== "object" || result.data === void 0 || result.data === null) throw new Error("上游 API 未返回数据");
    return result.data;
  };
  const handlers = {
    init: async () => ({}),
    home: async () => ({ class: CLASSES, filters: {}, list: items(await api("home/hotSearch")) }),
    category: async (request) => {
      const body = request.body || {}, filters = body.filters || {}, page = pageNumber(body.page), type = String(filters.cateId || body.id || "1");
      if (!/^\d+$/.test(type)) return paginate([], page, 48);
      const result = await api("video/list", { area: filters.area, pageNum: page, type1: type, year: filters.year });
      return pageResult(result, page, 48);
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 8);
      const result = await api("video/searchByWord", { keyword: wd, pageNum: page, pageSize: 8 });
      return pageResult(result.result, page, 8);
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
        const result = await api("video/detail", { id });
        if (!result.vodName) throw new Error("未找到影片");
        const episodes = array(result.episodeList).filter((episode) => episode.nid !== void 0 && episode.nid !== null).map((episode, index) => ({ name: episode.name || "第" + (index + 1) + "集", id: { video: id, episode: String(episode.nid) } }));
        list.push({ vod_id: id, vod_name: text(result.vodName), vod_pic: result.vodPic || "", vod_year: String(result.vodYear || ""), vod_content: text(result.vodContent), vod_actor: text(result.vodActor), vod_director: text(result.vodDirector), ...playFields([{ name: "文采", episodes }]) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), legacy = raw.split("|||"), decoded = decodeId(raw);
      const video = decoded?.video || (legacy.length > 1 ? legacy[1] : ""), episode = decoded?.episode || (legacy.length > 1 ? legacy[0] : "");
      if (!video || !episode || !/^[A-Za-z0-9_-]+$/.test(video + episode)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const result = await api("v2/video/episode/url", { id: video, nid: episode });
      const media = array(result.list).find((item) => absoluteUrl(item?.url));
      if (!media) throw new Error("播放接口未返回地址");
      return playResult(media.url, { ...client.header(), Referer: client.base }, media.type || "");
    }
  };
  return { meta: { key: "wencai", name: "文采", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider,
  signature
};
