import _axios from "axios";
import https from "https";
import http from "http";
var DEFAULT_REQ_TIMEOUT_MS = Number.parseInt(process.env.CATPAW_REQ_TIMEOUT_MS || "20000", 10) || 2e4;
var req = _axios.create({
  timeout: DEFAULT_REQ_TIMEOUT_MS,
  httpsAgent: new https.Agent({ keepAlive: false, rejectUnauthorized: false, maxCachedSessions: 0 }),
  httpAgent: new http.Agent({ keepAlive: false }),
  proxy: false
});
var req_default = req;
var PC_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/95.0.4638.54 Safari/537.36";
import { init, detail as panDetail, play, proxy, getPanInfos } from "@catpaw/pan";
var BASE_URL = "https://www.mipan.so";
var PAGE_SIZE = 30;
var CACHE_TTL_MS = 5 * 60 * 1e3;
var HEADERS = { "User-Agent": PC_UA, Referer: BASE_URL + "/", Accept: "application/json" };
var PAN_HOSTS = {
  "pan.quark.cn": "quark",
  "drive.uc.cn": "uc",
  "www.alipan.com": "ali",
  "www.aliyundrive.com": "ali",
  "pan.baidu.com": "baidu",
  "pan.xunlei.com": "xunlei",
  "cloud.189.cn": "tianyi",
  "yun.139.com": "yidong",
  "caiyun.139.com": "yidong",
  "115.com": "115",
  "www.115.com": "115",
  "anxia.com": "115",
  "115cdn.com": "115",
  "guangyapan.com": "guangyapan",
  "www.guangyapan.com": "guangyapan"
};
var PAN_NAMES = {
  quark: "夸克网盘",
  uc: "UC网盘",
  ali: "阿里云盘",
  baidu: "百度网盘",
  xunlei: "迅雷网盘",
  tianyi: "天翼云盘",
  yidong: "移动云盘",
  "115": "115网盘",
  "123": "123网盘",
  guangyapan: "光鸭云盘"
};
var resultCache = new Map();
var token = "";
var tokenExpiresAt = 0;
var tokenPromise = null;
var text = (value) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
var pageNumber = (body) => Math.max(1, Number.parseInt(body?.page, 10) || 1);
function pageResult(items, page) {
  return {
    page,
    pagecount: Math.max(1, Math.ceil(items.length / PAGE_SIZE)),
    limit: PAGE_SIZE,
    total: items.length,
    list: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  };
}
async function send(path, options = {}) {
  try {
    return await req_default.request({
      url: BASE_URL + path,
      timeout: 15e3,
      validateStatus: () => true,
      ...options,
      headers: { ...HEADERS, ...options.headers }
    });
  } catch (_) {
    throw new Error("觅盘网络请求失败，请稍后重试");
  }
}
function jsonBody(response) {
  let data = response.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch (_) {
      return null;
    }
  }
  return data && typeof data === "object" && !Array.isArray(data) ? data : null;
}
function requireSuccess(response) {
  if (response.status < 200 || response.status >= 300) throw new Error("觅盘接口返回 HTTP " + response.status);
  const data = jsonBody(response);
  if (!data || data.code !== void 0 && data.code !== 0 && data.code !== 200) throw new Error("觅盘接口返回异常");
  return data;
}
async function ensureToken(rejected = "") {
  if (rejected && token === rejected) {
    token = "";
    tokenExpiresAt = 0;
  }
  if (token && Date.now() < tokenExpiresAt) return token;
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const data = requireSuccess(await send("/api/token", { timeout: 8e3 }));
    const value = text(data.token);
    if (!value) throw new Error("觅盘匿名认证失败");
    const ttl = Number(data.ttl) > 0 ? Number(data.ttl) * 1e3 : 72e5;
    token = value;
    tokenExpiresAt = Date.now() + ttl - Math.min(6e4, ttl / 5);
    return token;
  })();
  try {
    return await tokenPromise;
  } finally {
    tokenPromise = null;
  }
}
async function fetchResults(keyword) {
  const deadline = Date.now() + 2e4;
  let currentToken = await ensureToken();
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeout = Math.min(15e3, deadline - Date.now());
    if (timeout <= 0) throw new Error("觅盘搜索超时，请稍后重试");
    const response = await send("/api/search", { method: "POST", data: { kw: keyword }, timeout, headers: { "X-Mipan-Token": currentToken } });
    const json = jsonBody(response);
    if (attempt === 0 && ([401, 403].includes(response.status) || [401, 403].includes(json?.code))) {
      currentToken = await ensureToken(currentToken);
      continue;
    }
    const data = requireSuccess(response).data;
    const groups = data?.merged_by_type;
    if (!groups || typeof groups !== "object" || Array.isArray(groups)) throw new Error("觅盘搜索结果格式异常");
    return Object.values(groups).filter(Array.isArray).flat();
  }
}
async function getResults(keyword) {
  const now = Date.now();
  for (const [key, entry2] of resultCache) if (!entry2.promise && entry2.expiresAt <= now) resultCache.delete(key);
  const cached = resultCache.get(keyword);
  if (cached) return cached.promise || cached.records;
  const entry = { promise: null, records: [], expiresAt: 0 };
  entry.promise = fetchResults(keyword).then((records) => {
    entry.records = records;
    entry.expiresAt = Date.now() + CACHE_TTL_MS;
    return records;
  });
  resultCache.set(keyword, entry);
  while (resultCache.size > 30) resultCache.delete(resultCache.keys().next().value);
  try {
    return await entry.promise;
  } catch (error) {
    if (resultCache.get(keyword) === entry) resultCache.delete(keyword);
    throw error;
  } finally {
    entry.promise = null;
  }
}
function encodeId(kind, data) {
  return "mipan:" + Buffer.from(JSON.stringify({ kind, ...data }), "utf8").toString("base64url");
}
function decodeId(kind, id) {
  if (typeof id !== "string" || !/^mipan:[a-zA-Z0-9_-]+$/.test(id) || id.length > 32768) return null;
  try {
    const value = JSON.parse(Buffer.from(id.slice(6), "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) && value.kind === kind ? value : null;
  } catch (_) {
    return null;
  }
}
function normalizeItem(item, keyword = "") {
  try {
    const url = new URL(text(item?.url));
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    url.protocol = "https:";
    const key = PAN_HOSTS[url.hostname] || (/^(?:www\.)?(?:123684|123865|123912|123592)\.com$|^(?:www\.)?123pan\.(?:com|cn)$/.test(url.hostname) ? "123" : "");
    const pan = getPanInfos().find((info) => info.key === key && info.validator(url.href));
    if (!pan) return null;
    const accessCode = url.searchParams.get("pwd") || url.searchParams.get("password") || text(item.accessCode || item.password || item.pwd);
    if (accessCode) url.searchParams.set(pan.key === "115" ? "password" : "pwd", accessCode);
    return {
      url: url.href,
      panKey: pan.key,
      accessCode,
      title: text(item.title || item.note || keyword).replace(/^名称[：:]\s*/, ""),
      time: text(item.time || item.datetime)
    };
  } catch (_) {
    return null;
  }
}
function groupResults(records, keyword) {
  const groups = new Map();
  for (const record of records) {
    const item = normalizeItem(record, keyword);
    if (!item) continue;
    const url = new URL(item.url);
    url.searchParams.delete("pwd");
    url.searchParams.delete("password");
    url.searchParams.sort();
    const identity = item.panKey === "123" ? "123:" + url.pathname.toLowerCase() + url.hash : url.href;
    if (!groups.has(item.panKey)) groups.set(item.panKey, new Map());
    const group = groups.get(item.panKey);
    const previous = group.get(identity);
    if (!previous || !previous.accessCode && item.accessCode) group.set(identity, item);
  }
  return groups;
}
function panDisplay(key) {
  const pan = getPanInfos().find((info) => info.key === key);
  return { name: pan?.name && pan.name !== key ? pan.name : PAN_NAMES[key] || key, pic: pan?.pic || "" };
}
function isPanEnabled(key) {
  const host = Object.keys(PAN_HOSTS).find((value) => PAN_HOSTS[value] === key) || (key === "123" ? "www.123pan.com" : "");
  return host && getPanInfos().some((pan) => pan.key === key && pan.validator("https://" + host + "/s/probe"));
}
function resource(item) {
  const pan = panDisplay(item.panKey);
  const date = /^\d{4}-\d{2}-\d{2}/.exec(item.time)?.[0];
  return {
    vod_id: encodeId("resource", item),
    vod_name: item.title || pan.name,
    vod_pic: pan.pic,
    vod_remarks: [pan.name, date && !date.startsWith("0001") ? date : "", item.accessCode ? "码:" + item.accessCode : ""].filter(Boolean).join(" / "),
    type_name: pan.name
  };
}
async function home() {
  return { class: [], filters: {} };
}
async function search(inReq) {
  const keyword = text(inReq.body?.wd || inReq.body?.keyword);
  const page = pageNumber(inReq.body);
  if (!keyword || page > 1 || !getPanInfos().some((pan) => isPanEnabled(pan.key))) return pageResult([], page);
  const groups = groupResults(await getResults(keyword), keyword);
  const list = getPanInfos().filter((pan) => groups.has(pan.key)).map((pan) => {
    const display = panDisplay(pan.key);
    const id = encodeId("group", { keyword, panKey: pan.key });
    return {
      vod_id: id,
      vod_name: display.name,
      vod_pic: display.pic,
      vod_remarks: groups.get(pan.key).size + "条结果",
      vod_tag: "folder",
      type_id: "pan_category",
      type_name: "网盘分类",
      panType: pan.key,
      cate: { id, name: display.name }
    };
  });
  return pageResult(list, page);
}
async function category(inReq) {
  const body = inReq.body || {};
  const page = pageNumber(body);
  const group = decodeId("group", body.id || body.type_id || body.categoryId);
  const keyword = text(group?.keyword);
  if (!keyword || !isPanEnabled(group.panKey)) return pageResult([], page);
  const groups = groupResults(await getResults(keyword), keyword);
  const items = [...groups.get(group.panKey)?.values() || []].map(resource);
  return pageResult(items, page);
}
async function detail(inReq) {
  const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
  const list = [];
  for (const id of ids) {
    const payload = decodeId("resource", id);
    const item = payload && normalizeItem(payload);
    if (!item || item.panKey !== payload.panKey) continue;
    const shareUrl = item.panKey === "tianyi" && item.accessCode ? item.url + " 访问码:" + item.accessCode : item.url;
    const result = await panDetail([shareUrl], inReq);
    list.push({
      ...resource(item),
      vod_id: id,
      vod_content: result?.urls ? "" : "网盘未返回可播放的视频文件，请检查网盘配置或分享状态",
      vod_play_from: result?.froms || "",
      vod_play_url: result?.urls || "",
      vod_links: result?.links || []
    });
  }
  return { list };
}
var mipan_default = {
  meta: { key: "mipan", name: "觅盘", type: 3 },
  api: async (fastify) => {
    fastify.post("/init", init);
    fastify.post("/home", home);
    fastify.post("/category", category);
    fastify.post("/search", search);
    fastify.post("/detail", detail);
    fastify.post("/play", play);
    fastify.get("/proxy/:site/:what/:flag/:shareId/:fileId/:end", proxy);
  }
};
export {
  mipan_default as default
};
