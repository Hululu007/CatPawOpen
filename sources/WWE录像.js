import axios from "axios";
import { load } from "cheerio";
import { createHash } from "node:crypto";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 NetType/WIFI MicroMessenger/7.0.20.1781(0x6700143B) WindowsWechat(0x63090a13) UnifiedPCWindowsWechat(0xf2541412) XWEB/17043 Flue";
var HEADER = { "User-Agent": USER_AGENT, Referer: "https://mp.weixin.qq.com/" };
var CLASSES = [
  { type_id: "3857770410167123977", type_name: "WWE-SD" },
  { type_id: "3857775501129433090", type_name: "WWE-PPV" },
  { type_id: "3857769598401527818", type_name: "WWE-RAW" },
  { type_id: "3857771305349038097", type_name: "WWE-NXT" },
  { type_id: "3857773297022681089", type_name: "AEW" },
  { type_id: "3857774468558897159", type_name: "TNA" }
];
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var cleanName = (value) => String(value || "").replace(/[$#]/g, " ").replace(/\s+/g, " ").trim();
var articleRemarks = (item) => {
  const timestamp = Number(item.pubtime || item.create_time || 0), date = new Date(timestamp * 1e3);
  return timestamp > 0 && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "公开视频";
};
var encode = (value) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
var decode = (value) => {
  try {
    return JSON.parse(Buffer.from(String(value || ""), "base64url").toString("utf8"));
  } catch {
    return null;
  }
};
var imageHost = (hostname) => /^(?:mmbiz\.qpic\.cn|mmbiz\.qlogo\.cn|mmecimage\.cn)$/i.test(hostname);
function articleUrl(value) {
  try {
    const url = new URL(String(value || "").replace(/&amp;/g, "&"));
    return /^https?:$/.test(url.protocol) && url.hostname === "mp.weixin.qq.com" ? url.href : "";
  } catch {
    return "";
  }
}
function videoUrl(value) {
  try {
    const url = new URL(String(value || "").replace(/&amp;/g, "&"));
    return /^https?:$/.test(url.protocol) && (/\.(?:mp4|m3u8|flv)(?:$|[?#])/i.test(url.href) || /^(?:mpvideo\.qpic\.cn|wxapp\.tc\.qq\.com|ugcvideoss\.store\.qq\.com)$/i.test(url.hostname)) ? url.href : "";
  } catch {
    return "";
  }
}
function encodeArticleId(vid, url) {
  return encode({ vid, url });
}
function decodeArticleId(id) {
  const payload = decode(id);
  return payload && /^wxv_\d+$/.test(String(payload.vid || "")) && articleUrl(payload.url) ? { vid: String(payload.vid), url: articleUrl(payload.url) } : null;
}
function appendVideoId(url, vid) {
  const position = url.indexOf("#"), address = position < 0 ? url : url.slice(0, position), fragment = position < 0 ? "" : url.slice(position);
  return /[?&]vid=/.test(address) ? url : `${address}${address.includes("?") ? "&" : "?"}vid=${encodeURIComponent(vid)}${fragment}`;
}
function decodeJsString(token) {
  const source = String(token).slice(1, -1);
  let result = "";
  for (let index = 0; index < source.length; index++) {
    const ch = source[index];
    if (ch !== "\\") {
      result += ch;
      continue;
    }
    const next = source[++index];
    if (next === "x" || next === "u") {
      const digits = next === "x" ? 2 : 4, code = source.slice(index + 1, index + 1 + digits);
      if (new RegExp(`^[0-9a-f]{${digits}}$`, "i").test(code)) {
        result += String.fromCharCode(Number.parseInt(code, 16));
        index += digits;
        continue;
      }
    }
    const escapes = { n: "\n", r: "\r", t: "	", b: "\b", f: "\f", v: "\v", 0: "\0" };
    if (next === "\n") continue;
    if (next === "\r") {
      if (source[index + 1] === "\n") index++;
      continue;
    }
    result += escapes[next] ?? next ?? "";
  }
  return result.replace(/\\x26amp;|&amp;/gi, "&");
}
function extractArray(html) {
  const marker = /(?:['"]mp_video_trans_info['"]|mp_video_trans_info)\s*:\s*\[/.exec(String(html || ""));
  if (!marker) return "";
  const start = marker.index + marker[0].length - 1;
  let depth = 0, quote = "", escaped = false;
  for (let index = start; index < Math.min(html.length, start + 256 * 1024); index++) {
    const ch = html[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) return html.slice(start, index + 1);
  }
  return "";
}
function parseVideoTransInfo(html) {
  let literal = extractArray(String(html || ""));
  if (!literal) return [];
  const stringToken = /(['"])(?:\\.|(?!\1)[^\\])*?\1/g;
  const strings = [];
  literal = literal.replace(stringToken, (token, _quote, offset, text) => {
    const value = decodeJsString(token);
    if (/^\s*:/.test(text.slice(offset + token.length))) return JSON.stringify(value);
    strings.push(value);
    return JSON.stringify(`__wwe_string_${strings.length - 1}__`);
  }).replace(/JsDecode\(\s*("(?:\\.|[^"\\])*")\s*\)/g, "$1").replace(/("(?:\\.|[^"\\])*")\s*\*\s*1/g, "$1").replace(/([{,])\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":').replace(/,\s*([}\]])/g, "$1");
  let data;
  try {
    data = JSON.parse(literal, (_key, value) => {
      const match = typeof value === "string" && /^__wwe_string_(\d+)__$/.exec(value);
      return match ? strings[Number(match[1])] : value;
    });
  } catch {
    return [];
  }
  return Array.isArray(data) ? data.map((item) => ({
    url: videoUrl(item.url),
    quality: cleanName(item.video_quality_wording),
    width: String(item.width || ""),
    height: String(item.height || ""),
    duration: String(item.duration || "")
  })).filter((item) => item.url) : [];
}
function playbackChoices(html, vid) {
  const videos = parseVideoTransInfo(html).sort((a, b) => Number(b.height) - Number(a.height));
  const seen = new Set(), labels = new Map(), urls = [];
  for (const video of videos) {
    const url = appendVideoId(video.url, vid);
    if (seen.has(url)) continue;
    seen.add(url);
    const label = [video.quality, Number(video.height) > 0 ? video.height + "P" : ""].filter(Boolean).join(" ") || "画质";
    const n = (labels.get(label) || 0) + 1;
    labels.set(label, n);
    urls.push({ name: n === 1 ? label : label + " (" + n + ")", url, headers: HEADER });
  }
  if (!urls.length) throw Object.assign(new Error("WWE 当前文章没有公开视频或需要微信验证"), { statusCode: 502 });
  return urls.map((item, i) => ({ ...item, priority: urls.length - i }));
}
function albumArticles(data) {
  if (!Array.isArray(data?.getalbum_resp?.article_list)) return [];
  return data.getalbum_resp.article_list.filter((item) => item.vid && item.url && !Number(item.is_pay_subscribe)).filter((item) => decodeArticleId(encodeArticleId(String(item.vid), item.url)));
}
function imageUrl(value, request, rememberImage) {
  try {
    const url = new URL(String(value || ""));
    if (!/^https?:$/.test(url.protocol) || !imageHost(url.hostname)) return "";
    const host = String(request.headers?.["x-forwarded-host"] || request.headers?.host || "").split(",")[0].trim();
    if (!host) return url.href;
    const protocol = String(request.headers?.["x-forwarded-proto"] || request.protocol || "http").split(",")[0].trim() === "https" ? "https" : "http";
    const prefix = String(request.server?.prefix || "/spider/wwe/3").replace(/\/$/, "");
    return `${protocol}://${host}${prefix}/proxy/image/${rememberImage(url.href)}`;
  } catch {
    return "";
  }
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const albumStates = new Map();
  const images = new Map();
  let recent;
  function rememberImage(url) {
    const now = Date.now(), token = createHash("sha256").update(url).digest("hex").slice(0, 24);
    for (const [key, item] of images) if (item.expires <= now) images.delete(key);
    images.delete(token);
    images.set(token, { url, expires: now + 60 * 60 * 1e3 });
    while (images.size > 512) images.delete(images.keys().next().value);
    return token;
  }
  async function get(url, params, text = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return (await http.get(url, { params, headers: HEADER, timeout: 9e3, maxContentLength: 6 * 1024 * 1024, responseType: text ? "text" : "json", ...text ? { transformResponse: [(value) => value] } : {} })).data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) throw Object.assign(new Error("WWE 微信公开内容暂不可用"), { statusCode: 502 });
      }
    }
  }
  async function albumPage(category, page, started = Date.now()) {
    let state = albumStates.get(category);
    if (!state || Date.now() - state.at > 10 * 60 * 1e3) {
      state = { at: Date.now(), pages: new Map(), pending: new Map() };
      albumStates.set(category, state);
    }
    if (state.pages.has(page)) return state.pages.get(page);
    if (page > 12 && !state.pages.has(page - 1)) throw Object.assign(new Error("请从 WWE 合集首页继续浏览"), { statusCode: 400 });
    if (!state.pending.has(page)) state.pending.set(page, (async () => {
      const previous = page > 1 ? await albumPage(category, page - 1, started) : null;
      if (previous && !previous.hasMore) return { articles: [], hasMore: false };
      if (Date.now() - started > 18e3) throw Object.assign(new Error("WWE 合集翻页超时，请稍后重试"), { statusCode: 502 });
      const last = previous?.last;
      const data = await get("https://mp.weixin.qq.com/mp/appmsgalbum", {
        action: "paging",
        __biz: "MzAwMzAzMzU2OA==",
        album_id: category,
        count: 10,
        ...last ? { begin_msgid: String(last.msgid), begin_itemidx: String(last.itemidx || 1) } : {}
      });
      if (Number(data?.base_resp?.ret) !== 0 || !Array.isArray(data?.getalbum_resp?.article_list)) throw Object.assign(new Error("WWE 合集暂不可用或需要微信验证"), { statusCode: 502 });
      const raw = data.getalbum_resp.article_list, articles = albumArticles(data);
      const result = { articles, last: raw.at(-1), hasMore: raw.length > 0 && (data.getalbum_resp.continue_flag === void 0 ? raw.length === 10 : Number(data.getalbum_resp.continue_flag) === 1) };
      state.pages.set(page, result);
      return result;
    })().finally(() => {
      state.pending.delete(page);
    }));
    return state.pending.get(page);
  }
  return {
    meta: { key: "wwe", name: "WWE录像", type: 3, searchable: 0 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        albumStates.clear();
        images.clear();
        recent = void 0;
        return {};
      });
      fastify.post("/home", async () => ({ class: CLASSES, filters: {}, capabilities: { search: false } }));
      fastify.post("/category", async (request) => {
        const page = pageNumber(request.body?.page), category = String(request.body?.id || CLASSES[0].type_id);
        if (!CLASSES.some((item) => item.type_id === category)) return { page, pagecount: 1, limit: 10, total: 0, list: [] };
        const data = await albumPage(category, page);
        const list = data.articles.map((item) => ({ vod_id: encodeArticleId(String(item.vid), item.url), vod_name: String(item.title || ""), vod_pic: imageUrl(item.cover_img_1_1 || item.video_cover, request, rememberImage), vod_remarks: articleRemarks(item) }));
        return { page, pagecount: data.hasMore ? page + 1 : page, limit: 10, total: 0, list };
      });
      fastify.post("/detail", async (request) => {
        const payload = decodeArticleId(Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id);
        if (!payload) return { list: [] };
        const html = String(await get(payload.url, void 0, true));
        const $ = load(html), title = $("#js_video_page_title").text().replace(/\s+/g, " ").trim() || $("#activity-name").text().replace(/\s+/g, " ").trim();
        const id = encodeArticleId(payload.vid, payload.url);
        recent = { id, urls: playbackChoices(html, payload.vid), expires: Date.now() + 6e4 };
        return { list: [{
          vod_id: id,
          vod_name: title || "WWE录像",
          vod_content: title,
          vod_pic: imageUrl($('meta[property="og:image"]').attr("content") || "", request, rememberImage),
          vod_play_from: "WWE录像",
          vod_play_url: "正片$" + id
        }] };
      });
      fastify.post("/search", async (request) => ({ page: pageNumber(request.body?.page), pagecount: 1, limit: 10, total: 0, list: [], supported: false }));
      fastify.post("/play", async (request) => {
        const id = request.body?.id, payload = decodeArticleId(id);
        const urls = !payload ? [] : recent?.id === id && recent.expires > Date.now() ? recent.urls : playbackChoices(await get(payload.url, void 0, true), payload.vid);
        const url = urls[0]?.url || videoUrl(decode(id)?.url);
        const path = url && new URL(url).pathname.toLowerCase();
        const format = !path ? "" : path.endsWith(".m3u8") ? "hls" : path.endsWith(".flv") ? "flv" : "mp4";
        const result = { parse: 0, url, header: HEADER, ...format ? { format } : {}, extra: { nodanmu: true } };
        if (urls.length <= 1) return result;
        return { ...result, url: urls.flatMap((item) => [item.name, item.url]), data: url, urls };
      });
      fastify.get("/proxy/image/:id", async (request, reply) => {
        const token = String(request.params.id || "");
        if (!/^[a-f0-9]{24}$/.test(token)) return reply.code(400).send("invalid image");
        const item = images.get(token);
        if (!item || item.expires <= Date.now()) {
          images.delete(token);
          return reply.code(404).send("image expired");
        }
        const url = new URL(item.url);
        if (!/^https?:$/.test(url.protocol) || !imageHost(url.hostname)) return reply.code(400).send("invalid image");
        try {
          const response = await http.get(url.href, { headers: HEADER, timeout: 9e3, maxContentLength: 2 * 1024 * 1024, responseType: "arraybuffer", maxRedirects: 3 });
          const type = String(response.headers["content-type"] || "");
          if (!/^image\//i.test(type)) return reply.code(502).send("invalid image response");
          return reply.header("Content-Type", type).header("Cache-Control", "public, max-age=3600").send(Buffer.from(response.data));
        } catch {
          return reply.code(502).send("image unavailable");
        }
      });
    }
  };
}
var wwe_default = createSpider;
export {
  albumArticles,
  appendVideoId,
  createSpider,
  decodeArticleId,
  decodeJsString,
  wwe_default as default,
  encodeArticleId,
  parseVideoTransInfo
};
