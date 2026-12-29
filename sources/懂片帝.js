import axios2 from "axios";
import { createHmac, randomBytes } from "node:crypto";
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
var configSchema = { urls: { label: "站点地址（每行一个）", type: "text", default: "https://dongpian10.com" } };
var CLIENT_SIGN_SEED = "8b9a908a05eac640e1ee06f52acaa741bfe4ba9e004eeffdbeb635e532e06666";
var CLASSES = [{ type_id: "latest", type_name: "最新" }, { type_id: "movie", type_name: "电影" }, { type_id: "series", type_name: "剧集" }, { type_id: "short_drama", type_name: "短剧" }, { type_id: "anime", type_name: "动漫" }, { type_id: "variety", type_name: "综艺" }, { type_id: "documentary", type_name: "纪录片" }, { type_id: "sports", type_name: "体育" }];
var validCatalogId = (value) => /^[A-Za-z0-9_-]{1,1024}$/.test(String(value || ""));
var validToken = (value) => /^[A-Za-z0-9._~+\/=-]{1,8192}$/.test(String(value || ""));
var integer = (value, fallback = 0) => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
function signature(method, path, timestamp, nonce) {
  return createHmac("sha256", CLIENT_SIGN_SEED).update(method + "\n" + path + "\n" + timestamp + "\n" + nonce, "utf8").digest("hex");
}
function filters() {
  const year = (new Date()).getFullYear();
  const values = [{ key: "year", name: "年份", init: "", value: [{ n: "全部", v: "" }, ...Array.from({ length: year - 1999 }, (_, index) => ({ n: String(year - index), v: String(year - index) }))] }, { key: "area", name: "地区", init: "", value: [{ n: "全部", v: "" }, ...["中国大陆", "香港", "台湾", "美国", "韩国", "日本", "英国", "泰国", "印度"].map((value) => ({ n: value, v: value }))] }];
  return Object.fromEntries(CLASSES.map((item) => [item.type_id, values]));
}
function card(item, base) {
  return { vod_id: String(item?.id || ""), vod_name: text(item?.title), vod_pic: absoluteUrl(item?.poster_url || item?.carousel_url, base + "/"), vod_remarks: text(item?.remarks || [item?.year, array(item?.genres).join("/")].filter(Boolean).join(" · ")), vod_year: String(item?.year || ""), vod_area: text(item?.area), vod_actor: array(item?.actors).map(text).join(" "), vod_director: array(item?.directors).map(text).join(" ") };
}
function listing(data, page, base) {
  const pagination = data.pagination || {}, list = uniqueItems(array(data.cards).map((item) => card(item, base)));
  return { ...paginate(list, page, integer(pagination.limit, 24) || 24, pagination.has_more ? Math.max(page + 1, integer(pagination.next_page)) : page), total: integer(pagination.total, list.length) };
}
var lineKey = (line) => String(line?.id || line?.line_id || line?.key || line?.label || "");
var lineHint = (line) => /m3u8|hls/i.test(line?.url_kind || "") ? "hls" : /mp4/i.test(line?.url_kind || "") ? "mp4" : "";
function playbackLines(data) {
  const seen = new Set();
  return array(data.line_options).filter((line) => line && lineKey(line) && line.url && !seen.has(lineKey(line)) && seen.add(lineKey(line)));
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://dongpian10.com"], MOBILE_UA), http = ctx.http?.axios || axios2, sessions = new Map(), pending = new Map();
  let scope = "", activeBase = "";
  const sync = () => {
    const next = client.scope;
    if (next !== scope) {
      scope = next;
      activeBase = "";
      sessions.clear();
      pending.clear();
    }
    return client.bases();
  };
  const api = async (method, path, body, preferred, timeout = 1e4) => {
    const bases = sync(), selected = bases.includes(preferred) ? preferred : bases.includes(activeBase) ? activeBase : "";
    const candidates = selected ? [selected, ...bases.filter((base) => base !== selected)] : bases;
    let error;
    for (let attempt = 0; attempt < 2; attempt++) {
      const base = candidates[Math.min(attempt, candidates.length - 1)], timestamp = String(Date.now()), nonce = randomBytes(16).toString("hex");
      const session = sessions.get(base);
      if (session && session.expires <= Date.now()) sessions.delete(base);
      const cookie = sessions.get(base)?.cookie;
      try {
        const response = await http.request({ url: base + path, method, timeout, maxRedirects: 5, maxContentLength: 5 * 1024 * 1024, responseType: "text", transformResponse: [(value) => value], validateStatus: () => true, ...body !== void 0 ? { data: JSON.stringify(body) } : {}, headers: {
          ...client.header(base),
          "x-ai-movie-timestamp": timestamp,
          "x-ai-movie-nonce": nonce,
          "x-ai-movie-signature": signature(method, path, timestamp, nonce),
          "X-AI-Movie-Site-Host": new URL(base).host,
          "x-ai-movie-client-name": "movie-search-frontend",
          "x-ai-movie-client-version": "1.0.0",
          "x-ai-movie-protocol-version": "2026-07-05.library-v2.playback-v1",
          "Content-Type": "application/json",
          ...cookie ? { Cookie: cookie } : {}
        } });
        if (response.status < 200 || response.status >= 300) throw Object.assign(new Error("上游 HTTP " + response.status), { status: response.status });
        for (const value of array(response.headers?.["set-cookie"])) {
          const pair = String(value).split(";")[0];
          if (!pair.startsWith("ai_movie_session=")) continue;
          const seconds = Number(String(value).match(/Max-Age=(\d+)/i)?.[1] || 1800);
          if (pair.length > "ai_movie_session=".length && seconds > 0) sessions.set(base, { cookie: pair, expires: Date.now() + Math.min(seconds, 86400) * 1e3 });
          else sessions.delete(base);
        }
        const data = json(response.data);
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("上游 API 未返回数据");
        activeBase = base;
        return { data, base };
      } catch (failure) {
        error = failure;
        if (failure.status >= 400 && failure.status < 500) throw failure;
      }
    }
    throw error;
  };
  const ensureSession = async (base, timeout) => {
    sync();
    if (sessions.get(base)?.expires > Date.now()) return base;
    if (!pending.has(base)) {
      const promise = api("POST", "/v1/users/anonymous", {}, base, timeout).then((result) => result.base);
      pending.set(base, promise);
      promise.finally(() => {
        if (pending.get(base) === promise) pending.delete(base);
      }).catch(() => {
      });
    }
    return pending.get(base);
  };
  const resolve = (token, base) => api("GET", "/v1/playback/resolve/" + encodeURIComponent(token) + "?view=compact", void 0, base);
  const probe = async (url, header, hint, deadline, depth = 0) => {
    if (!isMediaUrl(url, hint) || Date.now() >= deadline) return "";
    const hls = hint === "hls" || /\.m3u8(?:[?#]|$)/i.test(url);
    const response = await client.external(url, { headers: { ...header, ...!hls ? { Range: "bytes=0-4095" } : {} }, timeout: Math.max(100, Math.min(4e3, deadline - Date.now())), responseType: "arraybuffer", maxContentLength: 512 * 1024 });
    const bytes = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data instanceof ArrayBuffer ? new Uint8Array(response.data) : String(response.data || ""));
    if (/^(?:text\/html|image\/)/i.test(String(response.headers["content-type"] || ""))) return "";
    const manifest = bytes.toString("utf8").trim();
    if (manifest.startsWith("#EXTM3U")) {
      const first = manifest.split(/\r?\n/).find((line) => line.trim() && !line.trim().startsWith("#"));
      if (!first) return "";
      if (manifest.includes("#EXT-X-STREAM-INF")) return depth < 2 ? probe(absoluteUrl(first.trim(), response.url), header, "hls", deadline, depth + 1) : "";
      return "hls";
    }
    return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp" ? "mp4" : "";
  };
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const result = await api("GET", "/v1/feed/home");
      return { class: CLASSES, filters: filters(), list: uniqueItems(array(result.data.sections).flatMap((section) => array(section.cards)).map((item) => card(item, result.base))).slice(0, 60) };
    },
    category: async (request) => {
      const body = request.body || {}, page = pageNumber(body.page), type = String(body.id || "latest"), selected = body.filters || {};
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, 24);
      const params = new URLSearchParams({ page: String(page), limit: "24", intent: "latest_catalog" });
      if (type !== "latest") params.set("kind", type);
      for (const key of ["year", "area"]) if (selected[key]) params.set(key, String(selected[key]));
      const result = await api("GET", "/v1/browse/catalog?" + params);
      return listing(result.data, page, result.base);
    },
    search: async (request) => {
      const page = pageNumber(request.body?.page), wd = String(request.body?.wd || "").trim();
      if (!wd) return paginate([], page, 24);
      const params = new URLSearchParams({ page: String(page), limit: "24", q: wd, intent: "catalog_search" }), result = await api("GET", "/v1/browse/catalog?" + params);
      return listing(result.data, page, result.base);
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!validCatalogId(id)) continue;
        const result = await api("GET", "/v1/catalog/" + encodeURIComponent(id)), data = result.data;
        if (!data.title) throw new Error("未找到影片");
        const episodes = array(data.episodes).filter((item) => validToken(item?.token));
        let lines = [];
        if (episodes.length) {
          try {
            lines = playbackLines((await resolve(episodes[0].token, result.base)).data);
          } catch {
          }
        }
        if (!lines.length) lines = [{ label: "懂片帝", id: "" }];
        list.push({ ...card(data, result.base), vod_id: id, vod_remarks: text(data.remarks || data.episode_progress_text), vod_content: text(data.description), ...playFields(lines.map((line) => ({ name: line.label || lineKey(line), episodes: episodes.map((episode, index) => ({ name: episode.title || "第" + (episode.number || index + 1) + "集", id: { token: String(episode.token), line: lineKey(line), label: String(line.label || "") } })) }))) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), decoded = decodeId(raw), legacy = raw.match(/^(\d+)\|(.+)$/), token = String(decoded?.token || legacy?.[2] || raw);
      if (!validToken(token)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const deadline = Date.now() + 24e3, result = await resolve(token), header = client.header(result.base), lines = playbackLines(result.data);
      const selected = decoded?.line ? lines.find((line) => lineKey(line) === decoded.line) || lines.find((line) => line.label === decoded.label) : legacy ? lines[Number(legacy[1])] : lines.find((line) => line.selected) || lines[0];
      const candidates = [selected, ...lines.filter((line) => line !== selected).sort((a, b) => Number(b.url_kind !== "resolve_ticket") - Number(a.url_kind !== "resolve_ticket"))].filter(Boolean);
      let attempts = 0;
      for (const line of candidates) {
        if (attempts >= 4 || Date.now() >= deadline) break;
        const ticket = line.url_kind === "resolve_ticket" && String(line.url).startsWith("resolve://") ? String(line.url).slice(10) : "";
        let url = absoluteUrl(line.url), hint = lineHint(line);
        if (!ticket && !isMediaUrl(url, hint)) continue;
        attempts++;
        try {
          if (ticket) {
            const base = await ensureSession(result.base, Math.max(100, Math.min(8e3, deadline - Date.now())));
            if (Date.now() >= deadline) break;
            const resolved = await api("POST", "/v1/playback/resolve-line?view=compact", { ticket }, base, Math.max(100, Math.min(8e3, deadline - Date.now())));
            url = absoluteUrl(resolved.data.line?.url);
            hint = lineHint(resolved.data.line);
          }
          const format = await probe(url, header, hint, deadline);
          if (format) return { ...playResult(url, header, format), ...selected && line !== selected ? { msg: "已切换到" + text(line.label || "备用线路") } : {} };
        } catch {
        }
      }
      throw new Error("播放线路未返回可用媒体");
    }
  };
  return { meta: { key: "dongpian", name: "懂片帝", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider,
  signature
};
