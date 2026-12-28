import { randomInt, createHash } from "node:crypto";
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
var configSchema = { urls: { label: "站点地址（每行一个）", type: "text", default: "https://www.kankanya.me\nhttps://www.kankanya.cc" } };
var CLASSES = [{ type_id: "dianying", type_name: "电影" }, { type_id: "juji", type_name: "剧集" }, { type_id: "zongyi", type_name: "综艺" }, { type_id: "dongman", type_name: "动漫" }];
var ALPHABET = "PXhw7UT1B0a9kQDKZsjIASmOezxYG4CHo5Jyfg2b8FLpEvRr3WtVnlqMidu6cN";
function encodeGate(value) {
  return Buffer.from([...String(value)].map((char) => {
    const position = ALPHABET.indexOf(char), rotated = position < 0 ? char : ALPHABET[(position + 3) % 62];
    return ALPHABET[randomInt(62)] + rotated + ALPHABET[randomInt(62)];
  }).join("")).toString("base64");
}
function decodeShift(value) {
  const raw = Buffer.from(value, "base64").toString("latin1");
  let result = "";
  for (let index = 1; index < raw.length; index += 3) {
    const position = ALPHABET.indexOf(raw[index]);
    result += position < 0 ? raw[index] : ALPHABET[(position + 59) % 62];
  }
  return result;
}
function decodeXor(value) {
  const key = "098f6bcd4621d373cade4e832627b4f6", raw = Buffer.from(value, "base64");
  const intermediate = Buffer.from(raw.map((byte, index) => byte ^ key.charCodeAt(index % key.length))).toString("latin1");
  const parts = Buffer.from(intermediate, "base64").toString("latin1").split("/");
  if (parts.length < 3) throw new Error("播放解码参数不足");
  const alphabet = json(Buffer.from(parts[0], "base64").toString()), replacement = json(Buffer.from(parts[1], "base64").toString());
  const encoded = Buffer.from(parts.slice(2).join("/"), "base64").toString("latin1");
  return [...encoded].map((char) => /^[A-Za-z]$/.test(char) && alphabet.includes(char) && replacement.indexOf(char) >= 0 ? alphabet[replacement.indexOf(char)] : char).join("");
}
function decodeMediaUrl(data) {
  for (const decoder of Number(data?.urlmode) === 1 ? [decodeXor, decodeShift] : [decodeShift, decodeXor]) {
    try {
      const url = absoluteUrl(decoder(String(data?.url || "")));
      if (url) return url;
    } catch {
    }
  }
  return "";
}
function cards(html, base, searching = false) {
  const $ = load(html), list = [];
  const elements = searching ? $(".module-card-item") : $("a.module-poster-item");
  elements.each((_, node) => {
    const element = $(node), link = element.is("a") ? element : element.find("a[href]").filter((_2, item) => /\/detail\//.test($(item).attr("href") || "")).first();
    const id = (link.attr("href") || "").match(/\/detail\/([A-Za-z0-9]+)\.html/)?.[1];
    list.push({ vod_id: id || "", vod_name: text(element.find(".module-poster-item-title, .module-card-item-title").first().text() || link.attr("title") || element.find("img").attr("alt")), vod_pic: picture(element, base), vod_remarks: text(element.find(".module-item-note").text()) });
  });
  return uniqueItems(list);
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://www.kankanya.me", "https://www.kankanya.cc"], MOBILE_UA), filterCache = new Map(), playlists = new Map();
  const get = async (path, options = {}, preferred) => {
    let response = await client.get(path, options, preferred);
    if (response.text.includes("人机验证")) {
      const body = new URLSearchParams({ value: encodeGate(response.url), token: encodeGate(Buffer.from(String(Math.floor(Date.now() / 1e3))).toString("base64")) });
      await client.get("/robot.php", { method: "POST", data: body.toString(), headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: response.url } }, response.base);
      response = await client.get(path, options, response.base);
      if (response.text.includes("人机验证")) throw new Error("上游验证未通过");
    }
    return response;
  };
  const filtersFor = async (type) => {
    const key = client.scope + "|" + type, cached = filterCache.get(key);
    if (cached && Date.now() - cached.at < 3e5) return cached.filters;
    const response = await get("/show/" + type + "-----------.html"), filters = showFilters(response.text, type);
    if (!filters.some((item) => item.key === "by")) filters.push({ key: "by", name: "", init: "", value: [{ n: "全部", v: "" }, { n: "最新", v: "time" }, { n: "人气", v: "hits" }, { n: "评分", v: "score" }] });
    if (filterCache.size >= 12) filterCache.clear();
    filterCache.set(key, { at: Date.now(), filters });
    return filters;
  };
  const handlers = {
    init: async () => ({}),
    home: async () => ({ class: CLASSES, filters: Object.fromEntries(await Promise.all(CLASSES.map(async (item) => [item.type_id, await filtersFor(item.type_id)]))) }),
    category: async (request) => {
      const type = String(request.body?.id || "dianying"), page = pageNumber(request.body?.page);
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, 40);
      const response = await get(showPath(type, page, request.body?.filters || {}));
      const $ = load(response.text);
      const pages = $("a[href]").map((_, node) => {
        const parts = ($(node).attr("href") || "").match(/\/show\/([^/?]+)\.html/)?.[1]?.split("-");
        return parts?.[0] === type ? Number(parts[8]) : 0;
      }).get().filter((value) => Number.isInteger(value) && value > 0);
      return paginate(cards(response.text, response.base), page, 40, pages.length ? Math.max(...pages) : void 0);
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 16);
      const response = await get("/search/" + encodeURIComponent(wd) + "----------" + page + "---.html");
      return paginate(cards(response.text, response.base, true), page, 16);
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!/^[A-Za-z0-9]+$/.test(id)) continue;
        const response = await get("/detail/" + id + ".html"), $ = load(response.text);
        const name = text($(".module-info-heading h1").first().text() || $("title").text()).replace(/详情介绍.*$/, "").trim();
        if (!name) throw new Error("未找到影片");
        const names = $("[data-dropdown-value]").map((_, node) => text($(node).attr("data-dropdown-value"))).get(), groups = new Map();
        $("a.module-play-list-link").each((_, node) => {
          const link = $(node), path = link.attr("href"), match = (path || "").match(/^\/play\/([A-Za-z0-9]+)-(\d+)-(\d+)\.html$/);
          if (!match || match[1] !== id) return;
          const sid = Number(match[2]), episodes = groups.get(sid) || [];
          if (!episodes.some((episode) => episode.id.path === path)) episodes.push({ name: text(link.text()), id: { path } });
          groups.set(sid, episodes);
        });
        const lines = [...groups].map(([sid, episodes]) => ({ name: names[sid - 1] || "线路" + sid, episodes }));
        lines.sort((a, b) => Number(/FF|非凡/i.test(b.name)) - Number(/FF|非凡/i.test(a.name)));
        const field = (label) => text($(".module-info-item-title").filter((_, node) => $(node).text().replace(/[:：]/g, "") === label).siblings(".module-info-item-content").text());
        list.push({ vod_id: id, vod_name: name, vod_pic: picture($(".module-info-poster").first(), response.base), vod_content: text($(".module-info-introduction-content").text()), vod_actor: field("演员"), vod_director: field("导演"), vod_year: $(".module-info-tag-link").text().match(/(?:19|20)\d{2}/)?.[0] || "", ...playFields(lines) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), legacy = raw.match(/^([A-Za-z0-9]+)\|(\d+)\|(\d+)$/);
      const path = decodeId(raw)?.path || (legacy ? "/play/" + legacy.slice(1).join("-") + ".html" : raw);
      if (!/^\/play\/[A-Za-z0-9]+-\d+-\d+\.html$/.test(path)) return { parse: 1, url: "", header: {}, msg: "播放参数无效" };
      const response = await get(path), player = assignedJson(response.text);
      if (!player?.url) throw new Error("播放页未找到参数");
      const parsed = json((await get("/kkyplayer/api.php", { method: "POST", data: new URLSearchParams({ vid: player.url }).toString(), headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest", Referer: response.base + "/kkyplayer/index.php?vid=" + encodeURIComponent(player.url) } }, response.base)).data);
      if (Number(parsed.code) !== 200 || !parsed.data?.url) throw new Error("播放解析接口无数据");
      const url = decodeMediaUrl(parsed.data), header = client.header(response.base);
      if (!url) throw new Error("播放地址解码失败");
      if (!/m3u8|hls/i.test(parsed.data.type || "") && !/\.m3u8(?:[?#]|$)/i.test(url)) return playResult(url, header, parsed.data.type || "");
      const media = await client.external(url, { headers: header, maxContentLength: 2 * 1024 * 1024 });
      if (media.text.trim().startsWith("#EXTM3U")) return playResult(media.url, header, "hls");
      const decoded = Buffer.from(media.text.trim(), "base64").toString("utf8");
      if (!decoded.trim().startsWith("#EXTM3U")) throw new Error("上游线路未返回 HLS");
      const manifest = decoded.split(/\r?\n/).map((line) => line.startsWith("#") ? line.replace(/URI=[\x22]([^\x22]+)[\x22]/g, (_, uri) => "URI=" + String.fromCharCode(34) + absoluteUrl(uri, media.url) + String.fromCharCode(34)) : line.trim() ? absoluteUrl(line.trim(), media.url) : "").join("\n");
      const key = createHash("sha256").update(client.scope + media.url).digest("hex").slice(0, 24);
      if (playlists.size >= 20) playlists.clear();
      playlists.set(key, { manifest, scope: client.scope, expires: Date.now() + 3e5 });
      const host = request.headers?.["x-forwarded-host"] || request.headers?.host, protocol = request.headers?.["x-forwarded-proto"] || request.protocol || "http";
      if (!host) throw new Error("播放服务地址缺失");
      return playResult(protocol + "://" + host + "/spider/kankanya/3/playlist/" + key + ".m3u8", header, "hls");
    }
  };
  return { meta: { key: "kankanya", name: "看看鸭", type: 3 }, api: async (fastify) => {
    await registerWebRoutes(fastify, handlers, ctx, CLASSES);
    fastify.get("/playlist/:id.m3u8", async (request, reply) => {
      const cached = playlists.get(request.params.id);
      if (!cached || cached.scope !== client.scope || cached.expires < Date.now()) return reply.code(404).send("播放列表已失效");
      return reply.header("Content-Type", "application/vnd.apple.mpegurl").send(cached.manifest);
    });
  } };
}
export {
  configSchema,
  createSpider,
  decodeMediaUrl,
  encodeGate
};
