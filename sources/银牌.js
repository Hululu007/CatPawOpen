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
import { init, detail as panDetail, play, proxy, getPanInfos, deduplicateShareUrls } from "@catpaw/pan";
var BASE_URL = "https://so.yinpai.xyz";
var PAGE_SIZE = 10;
var CACHE_TTL_MS = 2 * 60 * 1e3;
var REMOTE_TYPES = { quark: "quark", baidu: "baidu", uc: "uc", "115": "115", "123": "123", ali: "aliyun", xunlei: "xunlei" };
var PAN_HOSTS = {
  "pan.quark.cn": "quark",
  "drive.uc.cn": "uc",
  "www.alipan.com": "ali",
  "www.aliyundrive.com": "ali",
  "pan.baidu.com": "baidu",
  "pan.xunlei.com": "xunlei",
  "115.com": "115",
  "www.115.com": "115",
  "anxia.com": "115",
  "115cdn.com": "115"
};
var PAN_NAMES = { quark: "夸克网盘", uc: "UC网盘", ali: "阿里云盘", baidu: "百度网盘", xunlei: "迅雷网盘", "115": "115网盘", "123": "123网盘" };
var pageCache = new Map();
var text = (value) => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
var pageNumber = (body) => Math.max(1, Number.parseInt(body?.page, 10) || 1);
var emptyPage = (page) => ({ page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] });
function encodeId(kind, data) {
  return "yinpai:" + Buffer.from(JSON.stringify({ kind, ...data }), "utf8").toString("base64url");
}
function decodeId(kind, id) {
  if (typeof id !== "string" || !/^yinpai:[a-zA-Z0-9_-]+$/.test(id) || id.length > 32768) return null;
  try {
    const data = JSON.parse(Buffer.from(id.slice(7), "base64url").toString("utf8"));
    return data && typeof data === "object" && !Array.isArray(data) && data.kind === kind ? data : null;
  } catch (_) {
    return null;
  }
}
function upstreamId(value) {
  const id = typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value);
  return /^[a-zA-Z0-9_-]{1,2048}$/.test(id) ? id : "";
}
function panInfo(key) {
  if (!Object.hasOwn(REMOTE_TYPES, key || "")) return null;
  const pan = getPanInfos().find((info) => info.key === key);
  const host = Object.keys(PAN_HOSTS).find((value) => PAN_HOSTS[value] === key) || (key === "123" ? "www.123pan.com" : "");
  return pan && host && pan.validator("https://" + host + "/s/probe") ? pan : null;
}
function panDisplay(key) {
  const pan = panInfo(key);
  return { name: pan?.name && pan.name !== key ? pan.name : PAN_NAMES[key] || key, pic: pan?.pic || "" };
}
function imageUrl(value) {
  if (!text(value)) return "";
  try {
    const url = new URL(value, BASE_URL);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch (_) {
    return "";
  }
}
async function requestApi(params) {
  let response;
  try {
    response = await req_default.get(BASE_URL + "/api.php", {
      params,
      timeout: 1e4,
      maxContentLength: 2 * 1024 * 1024,
      headers: { "User-Agent": PC_UA, Referer: BASE_URL + "/", Accept: "application/json" },
      validateStatus: () => true
    });
  } catch (_) {
    throw new Error("银牌网络请求失败，请稍后重试");
  }
  if (response.status !== 200) throw new Error("银牌接口返回 HTTP " + response.status);
  let json = response.data;
  if (typeof json === "string") {
    try {
      json = JSON.parse(json);
    } catch (_) {
      throw new Error("银牌接口返回异常");
    }
  }
  if (!json || typeof json !== "object" || !Array.isArray(json.list) || json.code !== void 0 && json.code !== 0 && json.code !== 1 && json.code !== 200) throw new Error("银牌接口返回异常");
  return json;
}
function normalizeResource(item, panKey, keyword = "") {
  const id = upstreamId(item?.vod_id || item?.upstreamId);
  if (!id) return null;
  return {
    upstreamId: id,
    panKey,
    title: text(item.vod_name || item.title || keyword),
    remarks: text(item.vod_remarks || item.remarks),
    pic: imageUrl(item.vod_pic || item.pic)
  };
}
function resource(item) {
  const display = panDisplay(item.panKey);
  return {
    vod_id: encodeId("resource", item),
    vod_name: item.title || display.name,
    vod_pic: item.pic || display.pic,
    vod_remarks: item.remarks || display.name,
    type_name: display.name,
    style: { type: "rect", ratio: 0.75 }
  };
}
async function getSearchPage(keyword, panKey, page) {
  const cacheKey = JSON.stringify([keyword, panKey, page]);
  const now = Date.now();
  for (const [key, entry2] of pageCache) if (!entry2.promise && entry2.expiresAt <= now) pageCache.delete(key);
  const cached = pageCache.get(cacheKey);
  if (cached) return cached.promise || cached.result;
  const entry = { promise: null, expiresAt: 0, result: null };
  entry.promise = requestApi({ type: REMOTE_TYPES[panKey], wd: keyword, pg: page }).then((json) => {
    const returnedPage = Math.max(1, Number.parseInt(json.page, 10) || page);
    const limit = Math.max(1, Number.parseInt(json.limit, 10) || PAGE_SIZE);
    const total = Math.max(0, Number.parseInt(json.total, 10) || json.list.length);
    const pagecount = Math.max(1, Number.parseInt(json.pagecount, 10) || Math.ceil(total / limit));
    const records = new Map();
    if (returnedPage === page) for (const item of json.list) {
      const record = normalizeResource(item, panKey, keyword);
      if (record && !records.has(record.upstreamId)) records.set(record.upstreamId, record);
    }
    entry.result = { page, pagecount, limit, total, records: [...records.values()] };
    entry.expiresAt = Date.now() + CACHE_TTL_MS;
    return entry.result;
  });
  pageCache.set(cacheKey, entry);
  while (pageCache.size > 90) pageCache.delete(pageCache.keys().next().value);
  try {
    return await entry.promise;
  } catch (error) {
    if (pageCache.get(cacheKey) === entry) pageCache.delete(cacheKey);
    throw error;
  } finally {
    entry.promise = null;
  }
}
function normalizeShare(value) {
  try {
    const url = new URL(text(value));
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    url.protocol = "https:";
    const key = PAN_HOSTS[url.hostname] || (/^(?:www\.)?(?:123684|123865|123912|123592)\.com$|^(?:www\.)?123pan\.(?:com|cn)$/.test(url.hostname) ? "123" : "");
    return getPanInfos().some((pan) => pan.key === key && pan.validator(url.href)) ? url.href : null;
  } catch (_) {
    return null;
  }
}
function parseShares(list) {
  const urls = [];
  for (const item of list) {
    for (const line of String(item?.vod_play_url || "").split("$$$")) {
      for (const part of line.split(/#(?=[^$#]*\$https?:\/\/)/i)) {
        const separator = part.indexOf("$");
        const candidate = separator >= 0 ? part.slice(separator + 1).trim() : part.trim();
        const url = normalizeShare(candidate);
        if (url) urls.push(url);
      }
    }
  }
  return deduplicateShareUrls(urls);
}
async function home() {
  return { class: [], filters: {} };
}
async function search(inReq) {
  const keyword = text(inReq.body?.wd || inReq.body?.keyword);
  const page = pageNumber(inReq.body);
  if (!keyword || page > 1) return emptyPage(page);
  const pans = getPanInfos().filter((pan) => panInfo(pan.key));
  const results = await Promise.allSettled(pans.map((pan) => getSearchPage(keyword, pan.key, 1)));
  if (results.length && results.every((result) => result.status === "rejected")) throw results[0].reason;
  const list = [];
  results.forEach((result, index) => {
    if (result.status !== "fulfilled" || !result.value.records.length) return;
    const pan = pans[index];
    const display = panDisplay(pan.key);
    const id = encodeId("group", { keyword, panKey: pan.key });
    list.push({
      vod_id: id,
      vod_name: display.name,
      vod_pic: display.pic,
      vod_remarks: result.value.total + "条结果",
      vod_tag: "folder",
      type_id: "pan_category",
      type_name: "网盘分类",
      panType: pan.key,
      cate: { id, name: display.name }
    });
  });
  return { page, pagecount: 1, limit: PAGE_SIZE, total: list.length, list };
}
async function category(inReq) {
  const body = inReq.body || {};
  const page = pageNumber(body);
  const group = decodeId("group", body.id || body.type_id || body.categoryId);
  const keyword = text(group?.keyword);
  if (!keyword || !panInfo(group.panKey)) return emptyPage(page);
  const first = await getSearchPage(keyword, group.panKey, 1);
  if (page > first.pagecount) return { page, pagecount: first.pagecount, limit: first.limit, total: first.total, list: [] };
  const result = page === 1 ? first : await getSearchPage(keyword, group.panKey, page);
  return { page, pagecount: result.pagecount, limit: result.limit, total: result.total, list: result.records.map(resource) };
}
async function detail(inReq) {
  const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
  const list = [];
  for (const id of ids) {
    const payload = decodeId("resource", id);
    if (!payload || !panInfo(payload.panKey)) continue;
    const item = normalizeResource(payload, payload.panKey);
    if (!item) continue;
    const resolved = await requestApi({ ids: item.upstreamId });
    const urls = parseShares(resolved.list);
    const result = urls.length ? await panDetail(urls, inReq) : null;
    list.push({
      ...resource(item),
      vod_id: id,
      vod_content: result?.urls ? "" : urls.length ? "网盘未返回可播放的视频文件，请检查网盘配置或分享状态" : "收录项未返回已启用网盘的有效分享链接",
      vod_play_from: result?.froms || "",
      vod_play_url: result?.urls || "",
      vod_links: result?.links || []
    });
  }
  return { list };
}
var yinpai_default = {
  meta: { key: "yinpai", name: "银牌", type: 3 },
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
  yinpai_default as default
};
