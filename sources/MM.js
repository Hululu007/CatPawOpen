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
async function registerWebRoutes(fastify, handlers, ctx, classes2 = []) {
  for (const route of ["init", "home", "category", "search", "detail", "play"]) {
    fastify.post("/" + route, async (request) => {
      try {
        return await handlers[route](request);
      } catch (error) {
        const message = /^(?:上游|站点|播放|详情|未找到|外部)/.test(error.message) && !/https?:|token|cookie/i.test(error.message) ? error.message.slice(0, 80) : "上游请求失败";
        const logger = ctx.logger || console;
        logger.warn?.(route + " " + message, error.code || error.name || "Error");
        if (route === "home") return { class: classes2, filters: {}, list: [], msg: message };
        if (route === "play") return { parse: 1, url: "", header: {}, msg: message };
        if (route === "init") return { msg: message };
        if (route === "detail") return { list: [], msg: message };
        return { ...paginate([], pageNumber(request.body?.page), 24), msg: message };
      }
    });
  }
}
var configSchema = { url: { label: "站点地址", type: "text", default: "https://4k-av.com" } };
var classes = [{ type_id: "movie", type_name: "电影" }, { type_id: "tv", type_name: "剧集" }];
var pagePath = /^\/(movie|tv)\/\d+-[\w-]+\/$/i;
var episodePattern = /\s*(?:第(\d+)季\s*)?第(\d+)集\s*$/;
function cards(html, base) {
  const $ = load(html);
  const seasons = new Set();
  return uniqueItems($(".NTMitem").map((_, node) => {
    const row = $(node), link = row.find(".title a").first(), path = link.attr("href");
    if (!pagePath.test(path) || /成人|情色|三级/.test(row.find(".tags").text())) return;
    let title = link.find("h2").text().trim() || link.attr("title") || "";
    if (path.startsWith("/tv/") && episodePattern.test(title)) {
      title = title.replace(/\s*第\d+集\s*$/, "");
      const season = title + ":" + row.find('.resyear label[title="年份"]').text();
      if (seasons.has(season)) return;
      seasons.add(season);
    }
    return {
      vod_id: path,
      vod_name: title,
      vod_pic: picture(row.find(".poster"), base) || picture(row, base),
      vod_remarks: row.find(".resyear label").map((_2, el) => $(el).text().trim()).get().join(" · ")
    };
  }).get());
}
function episodes($, path, title) {
  const current = title.match(episodePattern);
  if (!current) return [{ name: "正片", id: path }];
  const show = title.replace(episodePattern, "");
  const pages = new Map([[Number(current[2]), path]]);
  $("#rtlist a[title][href]").each((_, node) => {
    const item = $(node), href = item.attr("href"), name = item.attr("title").trim();
    const match = name.match(episodePattern);
    if (match && match[1] === current[1] && name.replace(episodePattern, "") === show && pagePath.test(href) && href.startsWith("/tv/")) pages.set(Number(match[2]), href);
  });
  return [...pages].sort(([a], [b]) => a - b).map(([number, id]) => ({ name: "第" + number + "集", id }));
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, [configSchema.url.default]);
  const getPage = async (path, mobile = false) => {
    const headers = { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
    if (mobile) headers["User-Agent"] = MOBILE_UA;
    return client.get(path, { headers });
  };
  async function listing(path, page) {
    if (!path || page !== 1) return paginate([], page, 40, page);
    const { text: text2, url } = await getPage(path);
    const list = cards(text2, url);
    return { ...paginate(list, page, list.length || 40, 1), total: list.length };
  }
  const handlers = {
    init: async () => ({}),
    home: async () => ({ class: classes, filters: {}, list: (await listing("/movie/", 1)).list }),
    category({ body }) {
      const id = classes.find((c) => c.type_id === body.id)?.type_id;
      return listing(id && "/" + id + "/", pageNumber(body.page));
    },
    search({ body }) {
      const wd = String(body.wd || "").trim();
      return listing(wd && "/s?u=" + encodeURIComponent(wd), pageNumber(body.page));
    },
    async detail({ body }) {
      const list = [];
      for (const path of ids(body.id).filter((id) => pagePath.test(id))) {
        const { text: text2, url } = await getPage(path, true), $ = load(text2);
        const title = $(".MainTitle").first().text().trim() || $("h1").first().text().trim();
        if (!title) continue;
        const meta = (label) => $(".videodetail span").filter((_, node) => $(node).text().startsWith(label)).first().text().replace(/^[^:：]*[:：]\s*/, "");
        const items = episodes($, path, title);
        list.push({
          vod_id: path,
          vod_name: title.replace(/\s*第\d+集\s*$/, ""),
          vod_pic: picture($("#MainContent_poster"), url),
          vod_year: meta("年份"),
          vod_remarks: meta("分辨率"),
          vod_duration: meta("片长"),
          type_name: $("#MainContent_tags a").map((_, node) => $(node).text().trim()).get().join(" / "),
          vod_content: $(".videodesc .cnline").first().text().trim(),
          ...playFields([{ name: "MM", episodes: items }])
        });
      }
      return { list };
    },
    async play({ body }) {
      const path = decodeId(body.id);
      if (typeof path !== "string" || !pagePath.test(path)) throw new Error("播放参数无效");
      const { text: text2, url } = await getPage(path, true), $ = load(text2);
      const media = $("video source[src], video[src]").map((_, el) => absoluteUrl($(el).attr("src"), url)).get().find((value) => isMediaUrl(value));
      if (!media) throw new Error("未找到视频直链");
      return playResult(media, { ...client.header(), Referer: url });
    }
  };
  return { meta: { key: "fourkmp", name: "MM", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, classes) };
}
export {
  configSchema,
  createSpider
};
