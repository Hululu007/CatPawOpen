import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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
function picture(element, base) {
  const direct = element.attr("data-bg") || element.attr("data-original");
  if (direct && !/logo_placeholder|data:image/i.test(direct)) return absoluteUrl(direct, base);
  const images = element.is("img, amp-img") ? element.toArray() : element.find("img, amp-img").toArray();
  for (const node of images) {
    const attributes = node.attribs || {};
    if (attributes.id === "noneCoverImg" || /display\s*:\s*none/i.test(attributes.style || "")) continue;
    const value = attributes["data-original"] || attributes["data-src"] || attributes.src;
    if (value && !/logo_placeholder|data:image/i.test(value)) return absoluteUrl(value, base);
  }
  return "";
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
function assignedJson(html, expression = /player_[a-z0-9_]+\s*=\s*/i) {
  const match = expression.exec(html);
  if (!match) return null;
  const start = html.indexOf("{", match.index + match[0].length);
  if (start < 0) return null;
  let depth = 0, quoted = false, escaped = false;
  for (let index = start; index < Math.min(html.length, start + 1e5); index++) {
    const char = html[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char.charCodeAt(0) === 92) escaped = true;
      else if (char.charCodeAt(0) === 34) quoted = false;
    } else if (char.charCodeAt(0) === 34) quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, index + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}
function decodePlayerUrl(player = {}) {
  let url = String(player.url || "");
  if (Number(player.encrypt) === 2) url = Buffer.from(url, "base64").toString("utf8");
  if (Number(player.encrypt) === 1 || Number(player.encrypt) === 2) {
    try {
      url = decodeURIComponent(url);
    } catch {
    }
  }
  return url;
}
function showPath(type, page, filters = {}) {
  return "/show/" + [type, filters.area, filters.by, filters.class, filters.lang, filters.letter, "", "", page, "", "", filters.year].map((value) => encodeURIComponent(value || "").replace(/-/g, "%2D")).join("-") + ".html";
}
function showFilters(html, type) {
  const $ = load(html), groups = { area: [], by: [], class: [], lang: [], letter: [], year: [] };
  const positions = { area: 1, by: 2, class: 3, lang: 4, letter: 5, year: 11 };
  $("a[href*=/show/]").each((_, node) => {
    const element = $(node), match = (element.attr("href") || "").match(/\/show\/([^/?]+)\.html/);
    if (!match) return;
    const parts = match[1].split("-");
    if (parts[0] !== String(type)) return;
    const selected = Object.entries(positions).filter(([, position2]) => parts[position2]);
    const name = text(element.text());
    if (selected.length !== 1 || !name || /^(?:全部|下一页|上一页|尾页|首页)$/.test(name)) return;
    const [key, position] = selected[0];
    let value = parts[position];
    try {
      value = decodeURIComponent(value);
    } catch {
    }
    if (!groups[key].some((option) => option.v === value)) groups[key].push({ n: name, v: value });
  });
  return Object.entries(groups).filter(([, values]) => values.length).map(([key, values]) => ({ key, name: "", init: "", value: [{ n: "全部", v: "" }, ...values] }));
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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://www.aizj.pro" } };
var UA = "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
var CLASSES = [{ type_id: "1", type_name: "电影" }, { type_id: "2", type_name: "连续剧" }, { type_id: "3", type_name: "综艺" }, { type_id: "4", type_name: "动漫" }];
var sha = (value) => createHash("sha256").update(value).digest();
var mac = (key, value) => createHmac("sha256", key).update(value).digest("hex").slice(0, 32);
function arxCrypt(bytes, key, decrypt = false) {
  if (!bytes.length || !key.length) return Buffer.alloc(0);
  const state = Uint8Array.from({ length: 256 }, (_, index) => index);
  let j = 0;
  for (let index = 0; index < 256; index++) {
    j = j + state[index] + key[index % key.length] & 255;
    [state[index], state[j]] = [state[j], state[index]];
  }
  let a = 0, b = 0;
  const step = () => {
    a = a + 1 & 255;
    b = b + state[a] & 255;
    [state[a], state[b]] = [state[b], state[a]];
    return state[state[a] + state[b] & 255];
  };
  for (let index = 0; index < 256; index++) step();
  const result = Buffer.alloc(bytes.length);
  let previous = key[0] ^ 165;
  for (let index = 0; index < bytes.length; index++) {
    const stream = step(), mix = (previous ^ index * 131 & 255) & 255, value = bytes[index];
    if (decrypt) {
      const rotated = (value >>> 3 | value << 5) & 255;
      result[index] = rotated - mix & 255 ^ stream;
      previous = value;
    } else {
      const rotated = (value ^ stream) + mix & 255;
      result[index] = (rotated << 3 | rotated >>> 5) & 255;
      previous = result[index];
    }
  }
  return result;
}
function sealParseRequest(ptk, pk, host, payload, nonce = randomBytes(12).toString("hex"), timestamp = Math.floor(Date.now() / 1e3)) {
  try {
    const token = JSON.parse(Buffer.from(ptk, "base64url").toString("utf8"));
    if (!token.n) return null;
    const mask = sha(String(token.n) + "|" + String(host).toLowerCase().replace(/:\d+$/, "") + "|IVDY_9X7K_2026");
    const publicKey = Buffer.from(pk, "base64url");
    if (publicKey.length !== mask.length) return null;
    const session = Buffer.from(publicKey.map((value, index) => value ^ mask[index])).toString("hex");
    const requestKey = sha(session + "|" + nonce + "|" + timestamp + "|req");
    const responseKey = sha(session + "|" + nonce + "|" + timestamp + "|res");
    const data = arxCrypt(Buffer.from(JSON.stringify(payload), "utf8"), requestKey).toString("base64url");
    return { body: { v: 1, t: ptk, n: nonce, ts: timestamp, d: data, m: mac(requestKey, nonce + "|" + timestamp + "|" + data) }, responseKey, nonce };
  } catch {
    return null;
  }
}
function openParseResponse(response, responseKey, nonce) {
  if (response?.v === 1) {
    if (!response.d || !response.n || !/^[0-9a-f]{32}$/i.test(response.m || "") || !responseKey) throw new Error("播放响应密文格式异常");
    const key = sha(Buffer.concat([responseKey, Buffer.from("|" + response.n)]));
    const expected = mac(key, nonce + "|" + response.n + "|" + response.d);
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(response.m.toLowerCase()))) throw new Error("播放响应签名校验失败");
    response = json(arxCrypt(Buffer.from(response.d, "base64url"), key, true).toString("utf8"));
  }
  return Number(response?.code) === 1 && absoluteUrl(response.url) ? { url: response.url, type: String(response.type || "") } : null;
}
function cards(html, base) {
  const $ = load(html), list = [];
  $(".ivdy-vod-cell").each((_, node) => {
    const element = $(node), link = element.find("a.ivdy-vod-poster").first();
    const id = (link.attr("href") || "").match(/\/detail\/(\d+)\.html/)?.[1];
    list.push({ vod_id: id || "", vod_name: text(link.attr("title") || element.find(".ivdy-vod-name").first().text()), vod_pic: picture(link, base), vod_remarks: text(element.find(".ivdy-vod-rem, .ivdy-badge").first().text()).replace(/^\(|\)$/g, "") });
  });
  return uniqueItems(list);
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://www.aizj.pro"], UA), filterCache = new Map();
  const filtersFor = async (type) => {
    const key = client.scope + "|" + type, cached = filterCache.get(key);
    if (cached && Date.now() - cached.at < 3e5) return cached.filters;
    const response = await client.get("/show/" + type + "-----------.html"), filters = showFilters(response.text, type);
    if (!filters.some((item) => item.key === "by")) filters.push({ key: "by", name: "", init: "", value: [{ n: "最新", v: "" }, { n: "上映时间", v: "time" }, { n: "人气", v: "hits" }, { n: "评分", v: "score" }] });
    if (filterCache.size >= 12) filterCache.clear();
    filterCache.set(key, { at: Date.now(), filters });
    return filters;
  };
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const filters = Object.fromEntries(await Promise.all(CLASSES.map(async (item) => [item.type_id, await filtersFor(item.type_id)])));
      return { class: CLASSES, filters };
    },
    category: async (request) => {
      const type = String(request.body?.id || "1"), page = pageNumber(request.body?.page);
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, 48);
      const response = await client.get(showPath(type, page, request.body?.filters || {}));
      const total = Number(response.text.match(/共有<em>(\d+)<\/em>个筛选结果/)?.[1] || 0);
      return { ...paginate(cards(response.text, response.base), page, 48, total ? Math.ceil(total / 48) : void 0), total };
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 36);
      const response = await client.get("/search/" + encodeURIComponent(wd) + "----------" + page + "---.html");
      const $ = load(response.text), pages = $("a.ivdy-page-btn[href]").map((_, node) => {
        const match = ($(node).attr("href") || "").match(/----------(\d+)---\.html(?:[?#].*)?$/);
        return match ? pageNumber(match[1]) : page;
      }).get();
      return paginate(cards(response.text, response.base), page, 36, Math.max(page, ...pages));
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!/^\d+$/.test(id)) continue;
        const response = await client.get("/detail/" + id + ".html"), $ = load(response.text);
        const name = text($("[data-vod-name]").first().attr("data-vod-name") || $("title").text().match(/《([^》]+)》/)?.[1] || $("h1").first().text());
        if (!name) throw new Error("未找到影片");
        const tabs = $(".ivdy-source-tab").map((_, node) => text($(node).text())).get(), groups = new Map();
        $("a[href]").each((_, node) => {
          const link = $(node), path = link.attr("href"), match = (path || "").match(/^\/play\/(\d+)-(\d+)-(\d+)\.html$/);
          if (!match || match[1] !== id) return;
          const sid = Number(match[2]), episodes = groups.get(sid) || [];
          if (!episodes.some((episode) => episode.id.path === path)) episodes.push({ name: text(link.attr("title") || link.text()), id: { path } });
          groups.set(sid, episodes);
        });
        const lines = [...groups].map(([sid, episodes]) => ({ name: tabs[sid - 1] || "线路" + sid, episodes }));
        lines.sort((a, b) => Number(/FF|非凡/i.test(b.name)) - Number(/FF|非凡/i.test(a.name)));
        const metadata = (label) => text($(".ivdy-detail-meta em").filter((_, node) => $(node).text().replace(/[:：]/g, "") === label).parent().clone().children("em").remove().end().text());
        list.push({ vod_id: id, vod_name: name, vod_pic: picture($(".ivdy-detail-poster").first(), response.base), vod_year: $(".ivdy-stat-val").text().match(/(?:19|20)\d{2}/)?.[0] || "", vod_actor: metadata("主演"), vod_director: metadata("导演"), vod_content: text($(".ivdy-play-desc").text() || $("meta[name=description]").attr("content")).replace(/^简介[:：]/, ""), ...playFields(lines) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), path = decodeId(raw)?.path || raw;
      if (!/^\/play\/\d+-\d+-\d+\.html$/.test(path)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const response = await client.get(path), player = assignedJson(response.text), header = client.header(response.base);
      if (!player) throw new Error("播放页未找到参数");
      const url = decodePlayerUrl(player);
      if (isMediaUrl(url)) return playResult(url, header);
      const $ = load(response.text), box = $("#ivdy-play-box"), attribute = (name) => box.attr("data-" + name) || "";
      const sealed = sealParseRequest(attribute("ptk"), attribute("pk"), new URL(response.base).host, { url, from: String(player.from || ""), vid: Number(attribute("vod-id") || player.id || 0), sid: Number(attribute("sid") || player.sid || 1), nid: Number(attribute("nid") || player.nid || 1), ut: attribute("ut") });
      if (sealed) {
        const api = absoluteUrl(response.text.match(/[\x22']parseApi[\x22']\s*:\s*[\x22']([^\x22']+)/)?.[1] || "/danmu/parse.html", response.base);
        if (api && new URL(api).origin === new URL(response.base).origin) {
          try {
            const parsed = json((await client.get(new URL(api).pathname + new URL(api).search, { method: "POST", data: JSON.stringify(sealed.body), headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest", Referer: response.url } }, response.base)).data);
            const opened = openParseResponse(parsed, sealed.responseKey, sealed.nonce);
            if (opened) return playResult(opened.url, header, opened.type);
          } catch (error) {
            (ctx.logger || console).warn?.("爱追剧线路解析失败", error.code || error.name);
          }
        }
      }
      const prefixed = url.match(/^[A-Za-z]{2,4}_([A-Za-z0-9+/=_-]+)$/);
      const decoded = prefixed ? Buffer.from(prefixed[1], "base64").toString("utf8") : url;
      return { parse: 1, url: absoluteUrl(decoded) || response.url, header };
    }
  };
  return { meta: { key: "aizj", name: "爱追剧", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  arxCrypt,
  configSchema,
  createSpider,
  openParseResponse,
  sealParseRequest
};
