import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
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
var configSchema = { urls: { label: "站点地址（每行一个）", type: "text", default: "https://m.fktv.me\nhttps://fktv.me" } };
var CLIENT_KEY = "9ed1a661a6ab787a";
var CLASSES = [{ type_id: "6", type_name: "电影" }, { type_id: "5", type_name: "电视剧" }, { type_id: "7", type_name: "动漫" }, { type_id: "4", type_name: "综艺" }, { type_id: "9", type_name: "短剧" }, { type_id: "8", type_name: "纪录片" }, { type_id: "11", type_name: "电影解说" }];
var TAGS = {
  "6": [["喜剧片", "299"], ["爱情片", "302"], ["动作片", "308"], ["战争片", "337"], ["犯罪片", "318"], ["奇幻片", "330"], ["科幻片", "327"]],
  "5": [["国产剧", "296"], ["港剧", "324"], ["台剧", "314"], ["韩剧", "325"], ["欧美剧", "295"], ["泰剧", "311"]],
  "7": [["国产动漫", "326"], ["日本动漫", "307"], ["欧美动漫", "323"]],
  "4": [["国产综艺", "316"], ["港台综艺", "336"], ["韩国综艺", "328"], ["日本综艺", "356"], ["其他综艺", "365"]],
  "9": [["穿越", "321"], ["甜宠", "301"], ["逆袭", "300"], ["重生", "309"]]
};
var LANGUAGES = [["国语", "1"], ["粤语", "2"], ["英语", "3"], ["韩语", "4"], ["日语", "5"], ["法语", "6"], ["泰语", "7"], ["其他语", "8"]];
var validId = (value) => /^[A-Za-z0-9_-]{1,128}$/.test(String(value || ""));
var numeric = (value, fallback) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
function encodeRequest(payload) {
  const cipher = createCipheriv("aes-128-ecb", Buffer.from(CLIENT_KEY, "utf8"), null);
  return Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]).toString("base64");
}
function responseData(data) {
  let result = data;
  if (typeof result !== "object" || Buffer.isBuffer(result)) {
    const raw = String(result || "").trim();
    if (/^[{[]/.test(raw)) result = json(raw);
    else {
      const decipher = createDecipheriv("aes-128-ecb", Buffer.from(CLIENT_KEY, "utf8"), null);
      result = json(Buffer.concat([decipher.update(Buffer.from(raw, "base64")), decipher.final()]).toString("utf8"));
    }
  }
  if (result?.status !== "y" || !result.data || typeof result.data !== "object") throw new Error("上游 API 未返回数据");
  return result.data;
}
function filters() {
  const years = [{ n: "全部", v: "" }, ...Array.from({ length: (new Date()).getFullYear() - 1999 }, (_, index) => ({ n: String((new Date()).getFullYear() - index), v: String((new Date()).getFullYear() - index) }))];
  return Object.fromEntries(CLASSES.map((item) => [item.type_id, [
    ...TAGS[item.type_id] ? [{ key: "tag_id", name: "类型", init: "", value: [{ n: "全部", v: "" }, ...TAGS[item.type_id].map(([n, v]) => ({ n, v }))] }] : [],
    { key: "year", name: "年份", init: "", value: years },
    { key: "language", name: "语言", init: "", value: [{ n: "全部", v: "" }, ...LANGUAGES.map(([n, v]) => ({ n, v }))] },
    { key: "order", name: "排序", init: "", value: [{ n: "最新", v: "" }, { n: "人气高低", v: "hot" }, { n: "收藏最多", v: "ranking" }] }
  ]]));
}
function card(item, base) {
  const score = String(item?.score || "");
  return { vod_id: String(item?.id || ""), vod_name: text(item?.name), vod_pic: absoluteUrl(item?.img_y_source || item?.img_y || item?.img_x_source || item?.img_x, base + "/"), vod_remarks: score && !/^0(?:\.0+)?$/.test(score) ? score : text(item?.release_at), vod_year: String(item?.release_at || "") };
}
function listing(data, page, base) {
  return { ...paginate(uniqueItems(array(data.data).map((item) => card(item, base))), page, numeric(data.page_size, 15), numeric(data.last_page, void 0)), total: numeric(data.total, 0) };
}
function mediaUrl(value, base) {
  const url = absoluteUrl(value, base + "/");
  if (!url) return "";
  const parsed = new URL(url);
  return parsed.pathname.startsWith("/ysapi/m3u8/") ? absoluteUrl(parsed.pathname + parsed.search, base + "/") : url;
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://m.fktv.me", "https://fktv.me"], MOBILE_UA), deviceId = randomBytes(16).toString("hex");
  let activeBase = "", activeScope = "";
  const api = async (endpoint, data = {}) => {
    const scope = client.scope, bases = client.bases();
    if (scope !== activeScope) {
      activeScope = scope;
      activeBase = "";
    }
    const candidates = activeBase && bases.includes(activeBase) ? [activeBase, ...bases.filter((base) => base !== activeBase)] : bases;
    let error;
    for (const base of candidates.slice(0, 2)) {
      try {
        const now = new Date(), pad = (value) => String(value).padStart(2, "0");
        const time = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate()) + " " + pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds());
        const payload = { deviceId, token: "", domain: new URL(base).host, referer: "", user_agent: MOBILE_UA, shareCode: "", channel: "", ip: "", data };
        const response = await client.external(base + "/ysapi/" + endpoint, { method: "POST", data: encodeRequest(payload), headers: { ...client.header(base), version: "1.0", deviceType: "h5", time, shareCode: "", channel: "", ip: "", "Content-Type": "application/octet-stream" } });
        const result = responseData(response.data);
        activeBase = base;
        return { data: result, base };
      } catch (failure) {
        error = failure;
      }
    }
    throw error;
  };
  const probe = async (url, header) => {
    if (!isMediaUrl(url)) return "";
    const hls = /\.m3u8(?:[?#]|$)/i.test(url);
    const response = await client.external(url, { headers: { ...header, ...!hls ? { Range: "bytes=0-4095" } : {} }, timeout: 4e3, responseType: "arraybuffer", maxContentLength: 256 * 1024 });
    const bytes = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data instanceof ArrayBuffer ? new Uint8Array(response.data) : String(response.data || ""));
    const type = String(response.headers["content-type"] || "");
    if (/^(?:text\/html|image\/)/i.test(type)) return "";
    const manifest = bytes.toString("utf8").trim();
    if (manifest.startsWith("#EXTM3U") && manifest.split(/\r?\n/).some((line) => line.trim() && !line.trim().startsWith("#"))) return "hls";
    return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp" ? "mp4" : "";
  };
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const result = await api("movie/search", { page: 1 });
      return { class: CLASSES, filters: filters(), list: listing(result.data, 1, result.base).list };
    },
    category: async (request) => {
      const body = request.body || {}, page = pageNumber(body.page), type = String(body.id || "6"), selected = body.filters || {};
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, 15);
      const data = { cat_id: type, page };
      for (const key of ["tag_id", "year", "language", "order"]) if (selected[key]) data[key] = String(selected[key]);
      const result = await api("movie/search", data);
      return listing(result.data, page, result.base);
    },
    search: async (request) => {
      const page = pageNumber(request.body?.page), wd = String(request.body?.wd || "").trim();
      if (!wd) return paginate([], page, 15);
      const result = await api("movie/search", { keywords: wd, page });
      return listing(result.data, page, result.base);
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!validId(id)) continue;
        const result = await api("movie/detail", { id, link_id: "", is_simple: "y" }), data = result.data;
        if (!data.name) throw new Error("未找到影片");
        const links = array(data.links).filter((item) => validId(item?.id));
        const lines = array(data.play_links).filter((item) => validId(item?.id)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (!lines.length) lines.push({ id: "", name: "凡客TV" });
        const episodes = (line) => links.map((item, index) => ({ name: /^\d+$/.test(String(item.name)) ? "第" + item.name + "集" : item.name || "第" + (index + 1) + "集", id: { movie: id, episode: String(item.id), line: String(line.id) } }));
        list.push({ ...card(data, result.base), vod_id: id, vod_content: text(data.description), vod_director: text(data.director), vod_actor: text(data.actor), vod_area: text(data.area), vod_lang: text(data.language), vod_score: String(data.score || ""), vod_remarks: text(data.child_title || data.categories), ...playFields(lines.map((line) => ({ name: line.name || line.id, episodes: episodes(line) }))) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), legacy = raw.split("|"), decoded = decodeId(raw);
      const movie = decoded?.movie || legacy[0], episode = decoded?.episode || legacy[1], selected = String(decoded?.line ?? legacy[2] ?? "");
      if (!validId(movie) || !validId(episode) || selected && !validId(selected)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const result = await api("movie/detail", { id: movie, link_id: episode, is_simple: "y" }), data = result.data, header = client.header(result.base);
      let candidates = array(data.play_links).map((line) => ({ id: String(line.id || ""), name: line.name || line.id, url: mediaUrl(line.m3u8_url, result.base) })).filter((line) => line.url);
      if (!candidates.length) {
        const direct = mediaUrl(data.playback_v2?.play_url, result.base);
        if (isMediaUrl(direct)) candidates.push({ id: "", name: "凡客TV", url: direct });
        if (!candidates.length && array(data.playback_v2?.video_lines).length) {
          const info = await api("system/info"), routes = array(info.data.video_playback?.routes);
          candidates = array(data.playback_v2.video_lines).map((line) => ({ id: String(line.line || ""), name: line.line, url: mediaUrl(line.h264?.url, routes.find((route) => route.line === line.line)?.cdn || result.base) })).filter((line) => line.url);
        }
      }
      candidates.sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
      const seen = new Set();
      for (const line of candidates.filter((item) => !seen.has(item.url) && seen.add(item.url)).slice(0, 3)) {
        try {
          const format = await probe(line.url, header);
          if (format) return { ...playResult(line.url, header, format), ...selected && line.id !== selected ? { msg: "已切换到" + text(line.name || "备用线路") } : {} };
        } catch {
        }
      }
      throw new Error("播放线路未返回可用媒体");
    }
  };
  return { meta: { key: "fktv", name: "凡客TV", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider,
  encodeRequest
};
