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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://ikanbot.eu.org" } };
var CLASSES = [{ type_id: "movie", type_name: "电影" }, { type_id: "tv", type_name: "剧集" }];
var FILTERS = Object.fromEntries([["movie", ["热门", "最新", "经典", "豆瓣高分", "冷门佳片", "华语", "欧美", "韩国", "日本", "动作", "喜剧", "爱情", "科幻", "悬疑", "恐怖", "动画", "豆瓣top250"]], ["tv", ["热门", "美剧", "英剧", "韩剧", "日剧", "国产剧", "港剧", "日本动画", "综艺", "纪录片"]]].map(([key, values]) => [key, [{ key: "class", name: "", init: "热门", value: values.map((value) => ({ n: value, v: value })) }]]));
function resourceToken(videoId, token) {
  if (!/^.*\d{4}$/.test(String(videoId)) || !token) return "";
  let remaining = String(token), result = "";
  for (const char of String(videoId).slice(-4)) {
    const offset = Number(char) % 3 + 1;
    if (remaining.length < offset + 8) return "";
    result += remaining.slice(offset, offset + 8);
    remaining = remaining.slice(offset + 8);
  }
  return result;
}
function doubanImageUrl(value) {
  const resolved = typeof value === "string" && value.length <= 4096 ? absoluteUrl(value) : "";
  if (!resolved) return "";
  const url = new URL(resolved);
  return !url.port && url.hostname.length <= 253 && /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.])+doubanio[.]com$/i.test(url.hostname) ? url.href : "";
}
function validImageId(value) {
  return typeof value === "string" && /^\d{1,16}$/.test(value);
}
function poster(img, base, request) {
  const value = absoluteUrl(img.attr("data-src") || img.attr("src"), base);
  if (!value || !new URL(value).hostname.endsWith(".doubanio.com")) return value;
  const image = doubanImageUrl(value);
  if (!image) return "";
  try {
    const host = String(request?.headers?.["x-forwarded-host"] || request?.headers?.host || "").split(",")[0].trim();
    const protocol = String(request?.headers?.["x-forwarded-proto"] || request?.protocol || "http").split(",")[0].trim().toLowerCase();
    if (!host || !["http", "https"].includes(protocol)) return "";
    const origin = new URL(protocol + "://" + host);
    if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) return "";
    const prefix = String(request?.server?.prefix || "/spider/ikanbot/3").replace(/\/+$/, "");
    const imageId = img.attr("id");
    return origin.origin + prefix + "/image/" + encodeId({ url: image, imageId: validImageId(imageId) ? imageId : void 0 });
  } catch {
    return "";
  }
}
function cards(html, base, search = false, request) {
  const $ = load(html), list = [];
  const selection = search ? $(".media").length ? $(".media") : $(".media-left").parent() : $(".col-xs-4.col-sm-3.col-md-2.item");
  selection.each((_, node) => {
    const element = $(node), link = element.find("a[href]").first(), image = link.find("img").first();
    const id = link.attr("href") || "", name = text(image.attr("alt") || element.find("h4, h5").first().text());
    list.push({ vod_id: id.startsWith("/") ? id : "", vod_name: name, vod_pic: poster(image, base, request), vod_remarks: text(element.find(".media-body h5 span").text()) });
  });
  return uniqueItems(list);
}
function nextLink(response, accept) {
  const $ = load(response.text), origin = new URL(response.base).origin;
  let next = "";
  $("a[href]").each((_, node) => {
    if (next) return;
    const link = absoluteUrl($(node).attr("href"), response.url);
    if (!link) return;
    const url = new URL(link);
    if (url.origin === origin && accept(url)) next = link;
  });
  return next;
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://ikanbot.eu.org"]), cursors = new Map();
  const cursorLimit = 64, cursorTtl = 3e5, searchRequestLimit = 4;
  let cursorScope = "";
  const cursorKey = (wd, page, base) => JSON.stringify([cursorScope, base, wd, page]);
  const getCursor = (wd, page, base) => {
    const key = cursorKey(wd, page, base), cached = cursors.get(key);
    if (cached?.expires <= Date.now()) {
      cursors.delete(key);
      return void 0;
    }
    return cached;
  };
  const saveCursor = (wd, page, base, value) => {
    const key = cursorKey(wd, page, base);
    cursors.delete(key);
    if (cursors.size >= cursorLimit) cursors.delete(cursors.keys().next().value);
    cursors.set(key, { ...value, expires: Date.now() + cursorTtl });
  };
  const endedSearch = (page, last) => ({ ...paginate([], page, 10), pagecount: last });
  const search = async (wd, page, request) => {
    const scope = client.scope;
    if (scope !== cursorScope) {
      cursors.clear();
      cursorScope = scope;
    }
    const base = client.base;
    if (page === 1) {
      const prefix = JSON.stringify([cursorScope, base, wd]).slice(0, -1) + ",";
      for (const key of cursors.keys()) if (key.startsWith(prefix)) cursors.delete(key);
    }
    const cached = getCursor(wd, page, base);
    if (cached?.lastPage !== void 0) return endedSearch(page, cached.lastPage);
    const unavailable = () => ({ ...paginate([], page, 10), msg: "该页暂不可直接跳转，请从第一页按顺序翻页" });
    if (!cached && page > searchRequestLimit) return unavailable();
    let currentPage = cached ? page : 1;
    let currentUrl = cached?.url || absoluteUrl("/search?q=" + encodeURIComponent(wd), base + "/");
    for (let attempt = 0; attempt < searchRequestLimit; attempt++) {
      const response = await client.external(currentUrl);
      const next = nextLink(response, (url) => url.pathname === "/search" && url.searchParams.get("q") === wd && Number(url.searchParams.get("p")) === currentPage + 1);
      saveCursor(wd, currentPage + 1, response.base, next ? { url: next } : { lastPage: currentPage });
      if (currentPage === page) return paginate(cards(response.text, response.base, true, request), page, 10, next ? page + 1 : page);
      if (!next) return endedSearch(page, currentPage);
      currentUrl = next;
      currentPage++;
    }
    return unavailable();
  };
  const handlers = {
    init: async () => ({}),
    home: async (request) => {
      const response = await client.get("/");
      return { class: CLASSES, filters: FILTERS, list: cards(response.text, response.base, false, request) };
    },
    category: async (request) => {
      const type = String(request.body?.id || "movie"), page = pageNumber(request.body?.page);
      if (!FILTERS[type]) return paginate([], page, 24);
      const value = String(request.body?.filters?.class || "热门");
      const selected = FILTERS[type][0].value.some((option) => option.v === value) ? value : "热门";
      const response = await client.get("/hot/index-" + type + "-" + encodeURIComponent(selected) + (page > 1 ? "-p-" + page : "") + ".html");
      const next = nextLink(response, (url) => {
        try {
          return decodeURIComponent(url.pathname) === "/hot/index-" + type + "-" + selected + "-p-" + (page + 1) + ".html";
        } catch {
          return false;
        }
      });
      return paginate(cards(response.text, response.base, false, request), page, 24, next ? page + 1 : page);
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 10);
      return search(wd, page, request);
    },
    detail: async (request) => {
      const list = [];
      for (const id of ids(request.body?.id)) {
        if (!/^\/(?:video|detail|subject|play)\/[A-Za-z0-9_-]+(?:\.html)?$/.test(id)) continue;
        const response = await client.get(id), $ = load(response.text), info = $(".item.result-info.active");
        const videoId = $("#current_id").attr("value"), encryptedToken = $("#e_token").attr("value"), type = $("#mtype").attr("value");
        const token = resourceToken(videoId, encryptedToken), name = text(info.find("h2").first().text());
        if (!name) continue;
        const vod = { vod_id: id, vod_name: name, vod_pic: poster(info.find("img").first(), response.base, request), vod_content: text(info.find(".summary, .description").text()), vod_play_from: "", vod_play_url: "" };
        if (videoId && type && token) {
          const result = json((await client.get("/api/getResN?videoId=" + encodeURIComponent(videoId) + "&mtype=" + encodeURIComponent(type) + "&token=" + encodeURIComponent(token), {}, response.base)).data);
          const lines = [];
          for (const resource of array(result.data?.list)) {
            let decoded;
            try {
              decoded = typeof resource.resData === "string" ? JSON.parse(resource.resData) : resource.resData;
            } catch {
              continue;
            }
            for (const line of array(decoded)) {
              if (!line.flag || !line.url) continue;
              const episodes = String(line.url).split("#").map((item) => {
                const delimiter = item.indexOf("$");
                return delimiter > 0 ? { name: item.slice(0, delimiter), id: { url: item.slice(delimiter + 1) } } : null;
              }).filter(Boolean);
              lines.push({ name: line.flag, episodes });
            }
          }
          lines.sort((a, b) => Number(b.name === "xiguam3u8") - Number(a.name === "xiguam3u8"));
          Object.assign(vod, playFields(lines));
        }
        list.push(vod);
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), meta = decodeId(raw);
      return playResult(meta?.url || raw, client.header());
    }
  };
  return { meta: { key: "ikanbot", name: "爱看", type: 3 }, api: async (fastify) => {
    await registerWebRoutes(fastify, handlers, ctx, CLASSES);
    fastify.get("/image/*", async (request, reply) => {
      const id = request.params["*"];
      const meta = typeof id === "string" && id.length <= 8192 && /^wa_[A-Za-z0-9_-]+$/.test(id) ? decodeId(id) : null;
      const url = doubanImageUrl(meta?.url), imageId = meta?.imageId;
      if (!url || imageId !== void 0 && !validImageId(imageId)) return reply.code(400).send("图片地址无效");
      const targets = [url];
      if (imageId) {
        const path = "/i/" + imageId + "?u=" + Buffer.from(url).toString("base64url");
        const backup = Number(imageId.slice(-1)) % 2 ? "imgp1" : "imgp2";
        targets[0] = "https://imgp.ikanbot.eu.org" + path;
        targets.push("https://" + backup + ".ikanbot.eu.org" + path);
      }
      const headers = { Referer: imageId ? "https://ikanbot.eu.org/" : "https://movie.douban.com/" };
      for (const target of targets) {
        try {
          const response = await client.external(target, { headers, responseType: "arraybuffer", maxRedirects: 0, timeout: 8e3 / targets.length, maxContentLength: 2 * 1024 * 1024 });
          const data = Buffer.from(response.data), type = String(response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
          const magic = data.subarray(0, 12).toString("hex");
          const valid = type === "image/jpeg" && magic.startsWith("ffd8ff") || type === "image/png" && magic.startsWith("89504e470d0a1a0a") || type === "image/gif" && /^474946383[79]61/.test(magic) || type === "image/webp" && magic.startsWith("52494646") && data.subarray(8, 12).toString() === "WEBP";
          if (!data.length || data.length > 2 * 1024 * 1024 || !valid || new URL(response.url).origin !== new URL(target).origin) continue;
          return reply.header("Content-Type", type).header("Cache-Control", "public, max-age=3600").send(data);
        } catch {
          continue;
        }
      }
      return reply.code(502).send("图片暂不可用");
    });
  } };
}
export {
  configSchema,
  createSpider,
  resourceToken
};
