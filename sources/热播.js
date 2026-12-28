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
var configSchema = { url: { label: "API站点地址", type: "text", default: "http://v.rbotv.cn" } };
var CLIENT_SIGN_SEED = "7gp0bnd2sr85ydii2j32pcypscoc4w6c7g5spl";
var PLAY_UA = "Mozilla/5.0 (Linux; Android 12; V2055A Build/SP1A.210812.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 Mobile Safari/537.36";
function multipart(params, boundary) {
  const lines = [];
  for (const [key, value] of Object.entries(params)) lines.push("--" + boundary, "Content-Disposition: form-data; name=" + String.fromCharCode(34) + key + String.fromCharCode(34), "", String(value ?? ""));
  lines.push("--" + boundary + "--", "");
  return { data: lines.join("\r\n"), headers: { "Content-Type": "multipart/form-data; boundary=" + boundary } };
}
function signedParams(params, timestamp = String(Math.floor(Date.now() / 1e3))) {
  return { ...params, sign: createHash("md5").update(CLIENT_SIGN_SEED + timestamp).digest("hex"), timestamp };
}
function items(data) {
  return array(data).map((item) => ({ vod_id: String(item?.vod_id || ""), vod_name: text(item?.vod_name), vod_pic: String(item?.vod_pic || ""), vod_remarks: text(item?.vod_remarks) })).filter((item) => item.vod_id && item.vod_name);
}
function lineHeaders(ua, referer) {
  const header = {};
  if (typeof ua === "string" && ua.trim()) header["User-Agent"] = ua.trim();
  const url = absoluteUrl(referer);
  if (url) header.Referer = url;
  return header;
}
function classesAndFilters(data) {
  const classes = [], filters = {};
  for (const item of array(data)) {
    const id = String(item.type_id || ""), name = text(item.type_name);
    if (!id || !name) continue;
    classes.push({ type_id: id, type_name: name });
    filters[id] = [["class", item.extend], ["area", item.area], ["lang", item.lang], ["year", item.year]].map(([key, values]) => ({ key, name: "", init: "", value: [{ n: "全部", v: "" }, ...array(values).map(String).filter((value) => value && value !== "全部").map((value) => ({ n: value, v: value }))] })).filter((group) => group.value.length > 1);
  }
  return { class: classes, filters };
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["http://v.rbotv.cn"], "okhttp-okgo/jeasonlzy"), mediaCache = new Map();
  const api = async (path, params) => {
    const body = multipart(signedParams(params), randomUUID());
    const response = await client.get("/v3/" + path, { method: "POST", ...body });
    const result = json(response.data);
    if (!result || typeof result !== "object" || !result.data) throw new Error("上游 API 未返回数据");
    return result.data;
  };
  const verifiedResult = async (url, header, type = "") => {
    if (!/\.m3u8(?:[?#]|$)/i.test(url)) return playResult(url, header, type);
    const cacheKey = JSON.stringify([client.scope, url, header]);
    if (mediaCache.get(cacheKey) > Date.now()) return playResult(url, header, type);
    let current = url, valid = false;
    for (let depth = 0; depth < 3; depth++) {
      const playlist = await client.external(current, { headers: header, timeout: 5e3, maxContentLength: 2 * 1024 * 1024 });
      if (!playlist.text.trim().startsWith("#EXTM3U")) throw new Error("上游线路未返回 HLS");
      const first = playlist.text.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith("#"));
      if (!first) throw new Error("播放列表为空");
      const target = absoluteUrl(first, playlist.url);
      if (!target) throw new Error("播放分片地址无效");
      if (/\.m3u8(?:[?#]|$)/i.test(target) || playlist.text.includes("#EXT-X-STREAM-INF")) {
        current = target;
        continue;
      }
      const segment = await client.external(target, { headers: { ...header, Range: "bytes=0-511" }, responseType: "stream", timeout: 5e3 });
      let prefix;
      if (segment.data && typeof segment.data.pipe === "function") {
        const chunks = [];
        let length = 0;
        try {
          for await (const chunk of segment.data) {
            const part = chunk.subarray(0, 512 - length);
            chunks.push(part);
            length += part.length;
            if (length >= 512) {
              segment.data.destroy();
              break;
            }
          }
        } catch (error) {
          if (!length) throw error;
        }
        prefix = Buffer.concat(chunks);
      } else prefix = Buffer.from(segment.data || "").subarray(0, 512);
      const contentType = String(segment.headers["content-type"] || ""), magic = prefix.subarray(0, 12).toString("hex");
      if (!prefix.length || /image\/|text\/html/i.test(contentType) || /^(?:89504e47|ffd8ff|47494638|52494646)/.test(magic) || /^\s*<(?:!doctype|html|head|body)/i.test(prefix.toString("utf8"))) throw new Error("播放分片返回图片或网页");
      valid = true;
      break;
    }
    if (!valid) throw new Error("播放列表层级过深");
    if (mediaCache.size >= 64) mediaCache.clear();
    mediaCache.set(cacheKey, Date.now() + 6e4);
    return playResult(url, header, type);
  };
  const handlers = {
    init: async () => ({}),
    home: async () => classesAndFilters((await api("type/top_type", { "": "" })).list),
    category: async (request) => {
      const body = request.body || {}, filters = body.filters || {}, page = pageNumber(body.page), type = String(body.id || "1");
      const result = await api("home/type_search", { area: String(filters.area || ""), year: String(filters.year || ""), type_id: type, page: String(page), lang: String(filters.lang || ""), class: String(filters.class || "") });
      const pages = Number(result.pagecount || result.pages);
      const pagecount = Number.isSafeInteger(pages) && pages > 0 ? pages : array(result.list).length >= 12 ? page + 1 : page;
      return paginate(items(result.list), page, 12, pagecount);
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd || page > 1) return { list: [], page, pagecount: 1, limit: 20, total: 0 };
      const result = await api("home/search", { keyword: wd });
      const list = items(result.list);
      return { list, page, pagecount: 1, limit: Math.max(list.length, 20), total: list.length };
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
        const result = await api("home/vod_details", { vod_id: id });
        if (!result.vod_name) throw new Error("未找到影片");
        const lines = array(result.vod_play_list).map((line, index) => {
          const header = lineHeaders(line.ua, line.referer);
          return { name: line.title || "线路" + (index + 1), episodes: array(line.urls).filter((episode) => episode.url).map((episode) => ({ name: episode.name || "播放", id: { url: episode.url, parsers: array(line.parse_urls).filter((url) => absoluteUrl(url)), type: episode.type || "", ...Object.keys(header).length ? { header } : {} } })) };
        });
        const rank = (name) => /线路一|线路1/.test(name) ? 0 : /线路四|线路4/.test(name) ? 1 : /线路三|线路3/.test(name) ? 2 : 3;
        lines.sort((a, b) => rank(a.name) - rank(b.name));
        list.push({ vod_id: id, vod_name: text(result.vod_name), vod_pic: result.vod_pic || "", vod_year: String(result.vod_year || ""), vod_area: text(result.vod_area), vod_class: text(result.vod_class), vod_content: text(result.vod_content), vod_actor: text(result.vod_actor), vod_director: text(result.vod_director), ...playFields(lines) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), decoded = decodeId(raw);
      const header = { "User-Agent": PLAY_UA, ...lineHeaders(decoded?.header?.["User-Agent"], decoded?.header?.Referer) };
      const url = decoded?.url || raw;
      const parsers = array(decoded?.parsers);
      if (!url || String(url).length > 16384 || !absoluteUrl(url) && !parsers.length) return { parse: 1, url: "", header, msg: "播放参数无效" };
      if (!parsers.length) return verifiedResult(url, header, decoded?.type || "");
      for (const parser of parsers.slice(0, 2)) {
        try {
          const parseUrl = parser.includes("{url}") ? parser.replace("{url}", encodeURIComponent(url)) : parser + encodeURIComponent(url);
          const result = json((await client.external(parseUrl, { headers: { "User-Agent": PLAY_UA }, timeout: 8e3 })).data);
          if (absoluteUrl(result.url) && !/错误/.test(result.msg || "")) return await verifiedResult(result.url, header, result.type || "");
        } catch (error) {
          (ctx.logger || console).warn?.("热播线路解析失败", error.code || error.name);
        }
      }
      return isMediaUrl(url) ? verifiedResult(url, header, decoded?.type || "") : { parse: 1, url: "", header, msg: "播放解析接口未返回直链" };
    }
  };
  return { meta: { key: "rebo", name: "热播", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx) };
}
export {
  configSchema,
  createSpider,
  multipart,
  signedParams
};
