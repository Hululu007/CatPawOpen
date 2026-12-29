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
import { ua, init, detail as panDetail, play, proxy, getPanInfos, deduplicateShareUrls } from "@catpaw/pan";
var BASE_URL = "https://gyweb.duckdns.org";
var PAGE_SIZE = 24;
var CACHE_TTL_MS = 5 * 60 * 1e3;
var CLASSES = [
  { type_id: "new", type_name: "最近更新" },
  { type_id: "all", type_name: "更新日历" }
];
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
  quark: "夸克",
  uc: "UC",
  ali: "阿里",
  baidu: "百度",
  xunlei: "迅雷",
  tianyi: "天翼",
  yidong: "移动",
  "115": "115",
  "123": "123",
  guangyapan: "光鸭"
};
var calendarCache = null;
var calendarPromise = null;
var text = (value) => String(value || "").replace(/\s+/g, " ").trim();
var pageNumber = (body) => Math.max(1, Number.parseInt(body?.page, 10) || 1);
function withCover(inReq, vod) {
  const host = inReq?.headers?.["x-forwarded-host"] || inReq?.headers?.host;
  if (!host || !/^[\w.:[\]-]+$/.test(host)) return { ...vod };
  const protocol = (inReq.headers["x-forwarded-proto"] || inReq.protocol) === "https" ? "https" : "http";
  return { ...vod, vod_pic: protocol + "://" + host + "/spider/gyweb/3/cover/" + vod.vod_id + ".jpg" };
}
function pageResult(items, page, inReq) {
  return {
    page,
    pagecount: Math.max(1, Math.ceil(items.length / PAGE_SIZE)),
    limit: PAGE_SIZE,
    total: items.length,
    list: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((item) => withCover(inReq, item.vod))
  };
}
function normalizeShare(value) {
  try {
    const url = new URL(text(value));
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    url.protocol = "https:";
    const key = PAN_HOSTS[url.hostname] || (/^(?:www\.)?(?:123684|123865|123912|123592)\.com$|^(?:www\.)?123pan\.(?:com|cn)$/.test(url.hostname) ? "123" : "");
    const pan = getPanInfos().find((info) => info.key === key && info.validator(url.href));
    return pan ? { url: url.href, pan } : null;
  } catch (_) {
    return null;
  }
}
function shareLinks(doc, element) {
  return doc(element).find("a.lk[href]").map((_, anchor) => normalizeShare(doc(anchor).attr("href"))).get();
}
function resourceId(value) {
  const id = text(value);
  return /^[1-9]\d{0,11}$/.test(id) ? id : "";
}
function parseCards(html) {
  const doc = load(html);
  const items = new Map();
  doc(".card").each((_, element) => {
    const card = doc(element);
    const anchor = card.find('.ttl a[href], a[href^="/r/"]').first();
    const id = resourceId(/^\/r\/(\d+)\/?$/.exec(anchor.attr("href") || "")?.[1]);
    const title = text(anchor.text());
    if (!id || !title || items.has(id)) return;
    const links = shareLinks(doc, element);
    const tags = card.find(".tag").map((_2, tag) => text(doc(tag).text())).get().filter(Boolean);
    const panKeys = [...new Set(links.map((link) => link.pan.key))];
    const remarks = [...new Set([...tags, ...panKeys.map((key) => PAN_NAMES[key] || key)])].join(" / ");
    items.set(id, {
      vod: { vod_id: id, vod_name: title, vod_pic: "", vod_remarks: remarks, vod_year: tags.find((tag) => /^\d{4}$/.test(tag)) || "" },
      panKeys,
      tags: tags.join(" "),
      state: text(card.find(".tag.ep").text())
    });
  });
  return [...items.values()];
}
function parseCalendar(html) {
  const doc = load(html);
  const items = new Map();
  doc('a[href^="/r/"]').each((_, anchor) => {
    const id = resourceId(/^\/r\/(\d+)\/?$/.exec(doc(anchor).attr("href") || "")?.[1]);
    const title = text(doc(anchor).text());
    if (!id || !title || items.has(id)) return;
    const meta = text(doc(anchor).closest(".row").find(".meta").text());
    items.set(id, { vod: { vod_id: id, vod_name: title, vod_pic: "", vod_remarks: meta }, panKeys: [], tags: meta, state: meta });
  });
  return [...items.values()];
}
async function fetchHtml(path) {
  let response;
  try {
    response = await req_default.get(BASE_URL + path, {
      headers: { "User-Agent": ua, Referer: BASE_URL + "/", Accept: "text/html,application/xhtml+xml" },
      timeout: 15e3,
      validateStatus: () => true
    });
  } catch (_) {
    throw new Error("观影视界网络请求失败，请稍后重试");
  }
  if (response.status !== 200) throw new Error("观影视界接口返回 HTTP " + response.status);
  if (typeof response.data !== "string" || !response.data.trim()) throw new Error("观影视界页面内容异常");
  return response.data;
}
async function calendar() {
  if (calendarCache && calendarCache.expiresAt > Date.now()) return calendarCache.items;
  if (calendarPromise) return calendarPromise;
  calendarPromise = fetchHtml("/calendar?days=365").then((html) => {
    const items = parseCalendar(html);
    calendarCache = { items, expiresAt: Date.now() + CACHE_TTL_MS };
    return items;
  });
  try {
    return await calendarPromise;
  } finally {
    calendarPromise = null;
  }
}
function filterItems(items, filters2 = {}) {
  const net = filters2.net === "guangya" ? "guangyapan" : filters2.net;
  return items.filter((item) => {
    if (net && !item.panKeys.includes(net)) return false;
    if (filters2.quality) {
      const pattern = /^(?:4k|2160p)$/i.test(filters2.quality) ? /4k|2160p/i : /1080p/i;
      if (!["4k", "2160p", "1080p"].includes(String(filters2.quality).toLowerCase()) || !pattern.test(item.tags)) return false;
    }
    if (filters2.state === "done" && !/完结|全集|全\s*\d+\s*[集期]/.test(item.state)) return false;
    if (filters2.state === "ongoing" && !/更新|连载/.test(item.state)) return false;
    return true;
  });
}
function filters() {
  const quality = { key: "quality", name: "画质", init: "", value: [{ n: "全部", v: "" }, { n: "4K", v: "4k" }, { n: "1080P", v: "1080p" }] };
  const state = { key: "state", name: "状态", init: "", value: [{ n: "全部", v: "" }, { n: "已完结", v: "done" }, { n: "连载中", v: "ongoing" }] };
  const pans = getPanInfos().filter((pan) => {
    const host = Object.keys(PAN_HOSTS).find((value) => PAN_HOSTS[value] === pan.key) || (pan.key === "123" ? "www.123pan.com" : "");
    return host && pan.validator("https://" + host + "/s/filter");
  });
  return {
    new: [{ key: "net", name: "网盘", init: "", value: [{ n: "全部", v: "" }, ...pans.map((pan) => ({ n: PAN_NAMES[pan.key] || pan.name, v: pan.key }))] }, quality, state],
    all: [quality, state]
  };
}
var covers = new Map();
var poster = (doc) => doc(".tcover img").attr("src") || doc('meta[property="og:image"]').attr("content") || "";
async function cover(inReq, reply) {
  const id = resourceId(inReq.params.id);
  if (!id) return reply.code(404).send();
  let entry = covers.get(id);
  if (!entry || entry.expires < Date.now()) {
    if (covers.size >= 256) covers.delete(covers.keys().next().value);
    const pending = fetchHtml("/r/" + id).then((html) => poster(load(html))).catch(() => {
      covers.delete(id);
      return "";
    });
    entry = { pending, expires: Date.now() + CACHE_TTL_MS };
    covers.set(id, entry);
  }
  const url = await entry.pending;
  if (!/^https:\/\/image\.tmdb\.org\/t\/p\/[\w-]+\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(url)) return reply.code(404).send();
  return reply.header("Cache-Control", "public, max-age=3600").redirect(url);
}
async function home(inReq) {
  return { class: CLASSES.map((item) => ({ ...item })), filters: filters(), list: parseCards(await fetchHtml("/")).map((item) => withCover(inReq, item.vod)) };
}
async function category(inReq) {
  const body = inReq.body || {};
  const page = pageNumber(body);
  const id = body.id || body.type_id || "new";
  if (!CLASSES.some((item) => item.type_id === id)) return pageResult([], page);
  const items = id === "all" ? await calendar() : parseCards(await fetchHtml("/"));
  const selected = body.filters || body.extend || body.ext || {};
  const selectedFilters = id === "all" ? { quality: selected.quality, state: selected.state } : selected;
  return pageResult(filterItems(items, selectedFilters), page, inReq);
}
async function search(inReq) {
  const keyword = text(inReq.body?.wd || inReq.body?.keyword);
  const page = pageNumber(inReq.body);
  return pageResult(keyword ? parseCards(await fetchHtml("/?q=" + encodeURIComponent(keyword))) : [], page, inReq);
}
async function detail(inReq) {
  const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
  const list = [];
  for (const value of ids) {
    const id = resourceId(value);
    if (!id) continue;
    const doc = load(await fetchHtml("/r/" + id));
    const title = text(doc(".tinfo h1, h1.ttitle, h1").first().text());
    if (!title) continue;
    const links = shareLinks(doc, doc.root());
    const shareUrls = deduplicateShareUrls(links.map((link) => link.url));
    const metadata = text(doc(".tmeta, .tline").text());
    const content = text(doc(".tov").first().text());
    const context = { mediaType: /电影/.test(metadata) && !/剧集|电视剧/.test(metadata) ? "movie" : "unknown", title };
    const result = shareUrls.length ? await panDetail(shareUrls, inReq, context) : null;
    list.push({
      vod_id: id,
      vod_name: title,
      vod_pic: poster(doc),
      vod_remarks: text(doc(".tag.ep").text()),
      vod_year: /\b\d{4}\b/.exec(metadata)?.[0] || "",
      vod_actor: text(doc(".tcast").text()).replace(/^主演\s*/, ""),
      vod_content: [content, result?.urls ? "" : shareUrls.length ? "网盘未返回可播放的视频文件，请检查网盘配置或分享状态" : "未发现已启用网盘的资源链接"].filter(Boolean).join("\n"),
      vod_play_from: result?.froms || "",
      vod_play_url: result?.urls || "",
      vod_links: result?.links || []
    });
  }
  return { list };
}
var gyweb_default = {
  meta: { key: "gyweb", name: "观影视界", type: 3 },
  api: async (fastify) => {
    fastify.post("/init", init);
    fastify.post("/home", home);
    fastify.post("/category", category);
    fastify.post("/search", search);
    fastify.post("/detail", detail);
    fastify.post("/play", play);
    fastify.get("/cover/:id.jpg", cover);
    fastify.get("/proxy/:site/:what/:flag/:shareId/:fileId/:end", proxy);
  }
};
export {
  gyweb_default as default
};
