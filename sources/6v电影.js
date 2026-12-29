import { load } from "cheerio";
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
var HOSTS = ["https://www.6vdy.org", "https://www.xb6v.com"];
var CLASSES = [
  ["xijupian", "喜剧片"],
  ["dongzuopian", "动作片"],
  ["aiqingpian", "爱情片"],
  ["kehuanpian", "科幻片"],
  ["kongbupian", "恐怖片"],
  ["juqingpian", "剧情片"],
  ["zhanzhengpian", "战争片"],
  ["jilupian", "纪录片"],
  ["donghuapian", "动画片"],
  ["dianshiju", "电视剧"],
  ["ZongYi", "综艺"]
].map(([type_id, type_name]) => ({ type_id, type_name }));
var PAN_HOSTS = {
  "pan.quark.cn": "quark",
  "drive.uc.cn": "uc",
  "pan.baidu.com": "baidu",
  "pan.xunlei.com": "xunlei",
  "www.alipan.com": "ali",
  "www.aliyundrive.com": "ali",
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
var SEARCH_TTL_MS = 2 * 60 * 1e3;
var searchCache = new Map();
var activeHost = HOSTS[0];
var text = (value) => String(value || "").replace(/\s+/g, " ").trim();
var pageNumber = (body) => Math.max(1, Number.parseInt(body?.page, 10) || 1);
var emptyPage = (page) => ({ page, pagecount: Math.max(1, page - 1), limit: 18, total: 0, list: [] });
function resourcePath(value) {
  const path = text(value);
  const match = /^\/([a-zA-Z0-9]+)(?:\/[a-zA-Z0-9]+)*\/\d+\.html$/.exec(path);
  return match && CLASSES.some((item) => item.type_id === match[1]) ? path : "";
}
function absoluteImage(value, host) {
  if (!text(value)) return "";
  try {
    const url = new URL(value, host);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch (_) {
    return "";
  }
}
async function fetchPage(path, options = {}) {
  const hosts = options.host ? [options.host] : [activeHost, ...HOSTS.filter((host) => host !== activeHost)];
  const deadline = Date.now() + 15e3;
  for (const host of hosts) {
    const timeout = Math.min(8e3, deadline - Date.now());
    if (timeout <= 0) break;
    let response;
    try {
      const config = {
        timeout,
        validateStatus: () => true,
        headers: {
          "User-Agent": PC_UA,
          Referer: host + "/",
          Accept: "text/html,application/xhtml+xml",
          ...options.data ? { "Content-Type": "application/x-www-form-urlencoded" } : {}
        },
        beforeRedirect(redirect) {
          if (!HOSTS.some((base) => new URL(base).hostname === redirect.hostname)) throw new Error("6v电影跳转到未知站点");
        }
      };
      response = options.data === void 0 ? await req_default.get(host + path, config) : await req_default.post(host + path, options.data, config);
    } catch (_) {
      continue;
    }
    if ([401, 403, 429].includes(response.status)) throw new Error("6v电影站点限制访问 HTTP " + response.status);
    if (response.status === 404) return { html: "", host, response };
    if (response.status === 200 && typeof response.data === "string" && response.data.trim()) {
      activeHost = host;
      return { html: response.data, host, response };
    }
  }
  throw new Error("6v电影暂时无法连接站点，请稍后重试");
}
function parsePage(html, host, page, search2 = false) {
  const doc = load(html);
  const items = new Map();
  doc('a.zoom[href], h2 a[rel="bookmark"][href]').each((_, anchor) => {
    let path;
    try {
      const url = new URL(doc(anchor).attr("href"), host);
      path = HOSTS.includes(url.origin) ? resourcePath(url.pathname) : "";
    } catch (_2) {
      return;
    }
    const title = text(doc(anchor).attr("title") || doc(anchor).text());
    if (!path || !title || items.has(path)) return;
    const image = doc(anchor).find("img").first();
    items.set(path, {
      vod_id: path,
      vod_name: title,
      vod_pic: absoluteImage(image.attr("data-src") || image.attr("src") || "", host),
      vod_remarks: "6v电影",
      style: { type: "rect", ratio: 0.75 }
    });
  });
  const list = [...items.values()];
  let pagecount = list.length ? page : Math.max(1, page - 1);
  doc('.pagination a[href], a[href*="index_"], a[href*="searchid="]').each((_, anchor) => {
    const href = doc(anchor).attr("href") || "";
    try {
      const url = new URL(href, host);
      if (!HOSTS.includes(url.origin)) return;
      const value = search2 ? Number.parseInt(url.searchParams.get("page"), 10) + 1 : Number.parseInt(/index_(\d+)\.html/.exec(url.pathname)?.[1], 10);
      if (Number.isFinite(value)) pagecount = Math.max(pagecount, value);
    } catch (_2) {
    }
  });
  const total = Number.parseInt(/共\s*(\d+)\s*条/.exec(doc(".pagination").text())?.[1], 10) || 0;
  return { page, pagecount, limit: 18, total, list };
}
function searchId(response, html, host) {
  const doc = load(html);
  const candidates = [
    response.request?.res?.responseUrl,
    response.request?.responseURL,
    response.headers?.location,
    ...doc('a[href*="searchid="]').map((_, anchor) => doc(anchor).attr("href")).get()
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate, host);
      const id = url.searchParams.get("searchid");
      if (HOSTS.includes(url.origin) && url.pathname === "/e/search/result/" && /^\d+$/.test(id || "")) return id;
    } catch (_) {
    }
  }
  return "";
}
async function firstSearch(keyword) {
  const now = Date.now();
  for (const [key, value] of searchCache) if (!value.promise && value.expiresAt <= now) searchCache.delete(key);
  const cached = searchCache.get(keyword);
  if (cached) return cached.promise || cached;
  const entry = { promise: null, expiresAt: 0 };
  entry.promise = (async () => {
    const data = new URLSearchParams({ keyboard: keyword, show: "title", tempid: "1", tbname: "article", mid: "1", dopost: "search" }).toString();
    const fetched = await fetchPage("/e/search/so.php", { data });
    entry.host = fetched.host;
    entry.id = searchId(fetched.response, fetched.html, fetched.host);
    entry.first = parsePage(fetched.html, fetched.host, 1, true);
    entry.expiresAt = Date.now() + SEARCH_TTL_MS;
    return entry;
  })();
  searchCache.set(keyword, entry);
  while (searchCache.size > 30) searchCache.delete(searchCache.keys().next().value);
  try {
    return await entry.promise;
  } catch (error) {
    if (searchCache.get(keyword) === entry) searchCache.delete(keyword);
    throw error;
  } finally {
    entry.promise = null;
  }
}
function normalizeShare(value) {
  try {
    const url = new URL(text(value).replace(/[。），,]+$/, ""));
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    url.protocol = "https:";
    const key = PAN_HOSTS[url.hostname] || (/^(?:www\.)?(?:123684|123865|123912|123592)\.com$|^(?:www\.)?123pan\.(?:com|cn)$/.test(url.hostname) ? "123" : "");
    const pan = getPanInfos().find((info) => info.key === key && info.validator(url.href));
    return pan ? url.href : null;
  } catch (_) {
    return null;
  }
}
function parseShares(doc) {
  const context = doc(".context").length ? doc(".context") : doc.root();
  const candidates = context.find("a[href]").map((_, anchor) => doc(anchor).attr("href")).get();
  candidates.push(...context.text().match(/https?:\/\/[^\s<>"']+/g) || []);
  return deduplicateShareUrls(candidates.map(normalizeShare).filter(Boolean));
}
async function home() {
  const fetched = await fetchPage("/xijupian/");
  return { class: CLASSES.map((item) => ({ ...item })), filters: {}, list: parsePage(fetched.html, fetched.host, 1).list };
}
async function category(inReq) {
  const body = inReq.body || {};
  const page = pageNumber(body);
  const id = body.id || body.type_id || "xijupian";
  if (!CLASSES.some((item) => item.type_id === id)) return emptyPage(page);
  const path = "/" + id + (page === 1 ? "/" : "/index_" + page + ".html");
  const fetched = await fetchPage(path);
  return parsePage(fetched.html, fetched.host, page);
}
async function search(inReq) {
  const keyword = text(inReq.body?.wd || inReq.body?.keyword);
  const page = pageNumber(inReq.body);
  if (!keyword) return emptyPage(page);
  const entry = await firstSearch(keyword);
  if (page === 1) return { ...entry.first, list: entry.first.list.map((item) => ({ ...item })) };
  if (!entry.id || page > entry.first.pagecount) return emptyPage(page);
  try {
    const fetched = await fetchPage("/e/search/result/?searchid=" + entry.id + "&page=" + (page - 1), { host: entry.host });
    return parsePage(fetched.html, fetched.host, page, true);
  } catch (error) {
    if (searchCache.get(keyword) === entry) searchCache.delete(keyword);
    throw error;
  }
}
async function detail(inReq) {
  const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
  const list = [];
  for (const value of ids) {
    const id = resourcePath(value);
    if (!id) continue;
    const fetched = await fetchPage(id);
    if (!fetched.html) continue;
    const doc = load(fetched.html);
    const title = text(doc(".article_container h2").first().text()) || text(doc("title").text()).replace(/-新版6v电影[\s\S]*$/, "").trim();
    if (!title) continue;
    const contentText = doc(".context").text().replace(/[ \t]+/g, " ").trim();
    const shares = parseShares(doc);
    const result = shares.length ? await panDetail(shares, inReq, { mediaType: /^\/(?:dianshiju|ZongYi)\//.test(id) ? "unknown" : "movie", title }) : null;
    list.push({
      vod_id: id,
      vod_name: title,
      vod_pic: absoluteImage(doc('meta[property="og:image"]').attr("content") || doc(".context img").first().attr("src") || "", fetched.host),
      vod_remarks: "6v电影",
      vod_year: /(?:年[代份]|上映日期)[：:]?\s*(\d{4})/.exec(contentText)?.[1] || "",
      vod_actor: text(/(?:演\s*员|主\s*演)[：:]?\s*([^\n]+)/.exec(contentText)?.[1]),
      vod_director: text(/导\s*演[：:]?\s*([^\n]+)/.exec(contentText)?.[1]),
      vod_content: [
        text(/简介[：:]?\s*([\s\S]*?)(?:下载地址|下载链接|$)/.exec(contentText)?.[1]) || text(contentText).slice(0, 1500),
        result?.urls ? "" : shares.length ? "网盘未返回可播放的视频文件，请检查网盘配置或分享状态" : "未发现已启用网盘的资源链接"
      ].filter(Boolean).join("\n"),
      vod_play_from: result?.froms || "",
      vod_play_url: result?.urls || "",
      vod_links: result?.links || []
    });
  }
  return { list };
}
var dy6v_default = {
  meta: { key: "dy6v", name: "6v电影", type: 3 },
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
  dy6v_default as default
};
