import axios2 from "axios";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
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
var configSchema = { urls: { label: "站点地址（每行一个）", type: "text", default: "https://freevideo.zqqds.cn" } };
var CLIENT_SIGN_SEED = Buffer.from("MXBRODZqZEROUVI1ODRDbUdJQ1BuZmR6eWRPTGZVL0VlYnRBS2taNWprRT0=", "base64");
var USER_AGENT = "okhttp/3.12.13";
var CLASSES = [{ type_id: "1", type_name: "短剧" }];
var GENRES = [["10", "强爽男频"], ["11", "女频虐恋"], ["12", "古装大剧"], ["13", "豪门总裁"], ["14", "重生逆袭"]];
var FILTERS = { "1": [{ key: "genre", name: "题材", init: "10@强爽男频", value: GENRES.map(([id, name]) => ({ n: name, v: id + "@" + name })) }] };
var validId = (value) => /^[A-Za-z0-9_-]{1,128}$/.test(String(value || ""));
function requestSignature(timestamp, nonce, body) {
  return createHmac("sha256", CLIENT_SIGN_SEED).update(timestamp + "\n" + nonce + "\n" + body, "utf8").digest("base64");
}
function card(item, base) {
  return { vod_id: String(item?.bookId || ""), vod_name: text(item?.bookName), vod_pic: absoluteUrl(item?.coverWap, base + "/"), vod_remarks: text(item?.finishStatusCn), vod_content: text(item?.introduction) };
}
function pageResult(list, page, limit, hasMore, total) {
  const count = typeof hasMore === "boolean" ? hasMore ? page + 1 : page : Number(total) > 0 ? Math.ceil(Number(total) / limit) : void 0;
  return { ...paginate(list, page, limit, count), total: Number.isSafeInteger(Number(total)) && Number(total) >= 0 ? Number(total) : 0 };
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://freevideo.zqqds.cn"], USER_AGENT), http = ctx.http?.axios || axios2;
  const state = { scope: "", base: "", device: "", userId: "", expires: 0, pending: null };
  const sync = () => {
    const scope = client.scope;
    if (scope !== state.scope) Object.assign(state, { scope, base: "", device: randomUUID().replaceAll("-", ""), userId: "", expires: 0, pending: null });
    return client.bases();
  };
  const send = async (code, params) => {
    const bases = sync(), scope = state.scope, candidates = bases.includes(state.base) ? [state.base, ...bases.filter((base) => base !== state.base)] : bases, body = JSON.stringify(params);
    let error;
    for (let attempt = 0; attempt < 2; attempt++) {
      const base = candidates[Math.min(attempt, candidates.length - 1)], timestamp = String(Date.now()), nonce = randomBytes(8).toString("hex");
      const common = { freeflow: 0, version: "3.12.0", pname: "com.dz.hmjc", channelCode: "HMJC1000000", utdidTmp: state.device, token: "", utdid: state.device, os: "android", osv: 33, brand: "Xiaomi", model: "MI 8", manu: "Xiaomi", userId: state.userId, session1: "", session2: "", ds: 0, p: 65, nonce, timeZone: "8", timestamp, recSwitch: true };
      try {
        const response = await http.request({ url: base + "/free-video-portal/portal/" + code, method: "POST", data: body, timeout: 1e4, maxRedirects: 5, maxContentLength: 5 * 1024 * 1024, responseType: "text", transformRequest: [(value) => value], transformResponse: [(value) => value], validateStatus: () => true, headers: {
          "User-Agent": USER_AGENT,
          Accept: "*/*",
          "Content-Type": "application/json; charset=utf-8",
          alg: "HG45LKBS",
          sign: requestSignature(timestamp, nonce, body),
          datas: JSON.stringify(common),
          wetruwtty: "mhdfiheowjfcslkjfwojo636",
          "X-Request-ID": randomUUID()
        } });
        if (response.status < 200 || response.status >= 300) throw Object.assign(new Error("上游 HTTP " + response.status), { status: response.status });
        const result = json(response.data);
        if (Number(result?.code) !== 0) throw Object.assign(new Error("上游 API 未返回数据"), { business: true });
        if (state.scope !== scope) throw Object.assign(new Error("站点配置已变更，请重试"), { business: true });
        state.base = base;
        return result;
      } catch (failure) {
        error = failure;
        if (failure.business || failure.status >= 400 && failure.status < 500) throw failure;
      }
    }
    throw error;
  };
  const ensureSession = async () => {
    sync();
    if (state.userId && state.expires > Date.now()) return;
    if (state.pending) return state.pending;
    const scope = state.scope;
    state.userId = "";
    const pending = (async () => {
      const result = await send("1103", {}), userId = String(result.userInfoVo?.userId || result.data?.userInfoVo?.userId || result.userId || "");
      if (!validId(userId)) throw new Error("上游游客初始化未返回标识");
      if (state.scope !== scope) throw new Error("站点配置已变更，请重试");
      state.userId = userId;
      state.expires = Date.now() + 30 * 60 * 1e3;
    })();
    state.pending = pending;
    try {
      await pending;
    } finally {
      if (state.pending === pending) state.pending = null;
    }
  };
  const api = async (code, params) => {
    await ensureSession();
    const result = await send(code, params);
    if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) throw new Error("上游 API 未返回数据");
    return result.data;
  };
  const categoryData = async (page, genre) => {
    const data = await api("1125", { recSwitch: true, storePageId: 10002, channelGroupId: "10", channelId: genre[0], channelName: genre[1], pageFlag: page, theaterSubscriptSwitch: true });
    const list = uniqueItems(array(data.columnData).flatMap((column) => array(column.videoData)).map((item) => card(item, state.base)));
    return pageResult(list, page, 18, data.hasMore);
  };
  const handlers = {
    init: async () => {
      await ensureSession();
      return {};
    },
    home: async () => ({ class: CLASSES, filters: FILTERS, list: (await categoryData(1, GENRES[0])).list }),
    category: async (request) => {
      const page = pageNumber(request.body?.page), type = String(request.body?.id || "1"), selected = String(request.body?.filters?.genre || FILTERS["1"][0].init), genre = GENRES.find(([id, name]) => id + "@" + name === selected);
      if (type !== "1" || !genre) return paginate([], page, 18);
      return categoryData(page, genre);
    },
    search: async (request) => {
      const page = pageNumber(request.body?.page), keyword = String(request.body?.wd || "").trim();
      if (!keyword) return paginate([], page, 15);
      const data = await api("1803", { keyword, page, size: 15, searchSource: "搜索按钮", hotWordType: 2, tagIds: "", reservationSwitch: true });
      return pageResult(uniqueItems(array(data.searchVos).map((item) => card(item, state.base))), page, 15, data.isMore, data.totalNum);
    },
    detail: async (request) => {
      const list = [];
      for (const raw of ids(request.body?.id)) {
        const id = raw.replace(/^河马@/, "");
        if (!validId(id)) continue;
        const chapters = array((await api("1132", { bookId: id })).chapterList).filter((item) => validId(item?.chapterId));
        const data = await api("1131", { bookId: id, ...chapters.length ? { chapterId: String(chapters[0].chapterId) } : {}, resolutionRate: "720P" }), info = data.videoInfo;
        if (!info?.bookName) throw new Error("未找到短剧");
        const episodes = chapters.map((chapter, index) => ({ name: chapter.chapterName || "第" + (index + 1) + "集", id: { book: id, chapter: String(chapter.chapterId) } }));
        list.push({ ...card(info, state.base), vod_id: id, vod_type: array(info.bookTags).map(text).join(","), vod_actor: array(info.protagonist).map((item) => text(typeof item === "object" ? item?.name : item)).join(","), ...playFields([{ name: "河马短剧", episodes }]) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), decoded = decodeId(raw), legacy = raw.split("@"), book = String(decoded?.book || legacy[0] || ""), chapter = String(decoded?.chapter || legacy[1] || "");
      if (!validId(book) || !validId(chapter)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const data = await api("1131", { bookId: book, chapterId: chapter, resolutionRate: "720P" }), content = data.videoInfo?.content || {};
      const urls = [...new Set([...array(content.mp4SwitchUrl), content.mp4Url].map((value) => absoluteUrl(value)).filter((value) => isMediaUrl(value, "mp4")))];
      if (!urls.length) throw new Error("播放接口未返回可用媒体");
      const header = client.header(state.base);
      return { parse: 0, url: urls.length === 1 ? urls[0] : urls.flatMap((url, index) => ["线路" + (index + 1), url]), header };
    }
  };
  return { meta: { key: "hema", name: "河马短剧", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider,
  requestSignature
};
