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
var configSchema = {
  url: { label: "站点地址", type: "text", default: "https://vip.wwgz.cn:5200/" },
  parseUrl: { label: "dJj线路解析接口", type: "text", default: "", description: "留空时保留播放页供播放器嗅探。" }
};
var UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 15_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.1 Mobile/15E148 Safari/604.1";
var CLASSES = [{ type_id: "1", type_name: "电影" }, { type_id: "2", type_name: "电视剧" }, { type_id: "3", type_name: "综艺" }, { type_id: "4", type_name: "动漫" }, { type_id: "26", type_name: "短剧" }];
var SUBTYPES = { 1: [["动作片", "5"], ["喜剧片", "6"], ["爱情片", "7"], ["科幻片", "8"], ["恐怖片", "9"], ["剧情片", "10"], ["战争片", "11"], ["惊悚片", "16"], ["奇幻片", "17"]], 2: [["国产剧", "12"], ["港台剧", "13"], ["日韩剧", "14"], ["欧美剧", "15"]], 4: [["动漫剧", "18"], ["动漫片", "19"]] };
function filtersFor(type) {
  return [
    { key: "cateId", name: "", init: type, value: [{ n: "全部", v: type }, ...(SUBTYPES[type] || []).map(([n, v]) => ({ n, v }))] },
    { key: "year", name: "", init: "", value: [{ n: "全部", v: "" }, ...Array.from({ length: 17 }, (_, index) => String(2026 - index)).map((value) => ({ n: value, v: value }))] },
    { key: "area", name: "", init: "", value: [{ n: "全部", v: "" }, ...["大陆", "香港", "台湾", "美国", "韩国", "日本", "泰国", "新加坡", "马来西亚", "印度", "英国", "法国", "加拿大"].map((value) => ({ n: value, v: value }))] },
    { key: "by", name: "", init: "", value: [{ n: "全部", v: "" }, { n: "时间", v: "time" }, { n: "人气", v: "hits" }, { n: "评分", v: "score" }] }
  ];
}
function sitePath(value, base) {
  const url = absoluteUrl(value, base + "/");
  if (!url || new URL(url).origin !== new URL(base).origin) return "";
  return new URL(url).pathname + new URL(url).search;
}
function cards(html, base, mode = "category") {
  const $ = load(html), list = [];
  const selector = mode === "search" ? ".ulPicTxt.clearfix > li" : mode === "home" ? "ul.resize_list > li" : "section.mod-bd.clearfix > div > ul > li";
  $(selector).each((_, node) => {
    const element = $(node), link = element.find("a[href]").first(), path = sitePath(link.attr("href"), base);
    const name = text(mode === "search" ? element.find(".sTit").text() : link.attr("title") || element.find(".sTit").text());
    if (!path) return;
    list.push({ vod_id: encodeId({ path }), vod_name: name, vod_pic: picture(element, base), vod_remarks: text(element.find(".pic-text").text()) });
  });
  return uniqueItems(list);
}
function scriptValue(html, name) {
  return html.match(new RegExp("\\b" + name + "\\s*=\\s*([\\x22\\x27])([\\s\\S]*?)\\1"))?.[2]?.replace(/\\\//g, "/") || "";
}
function listPagecount(html, currentUrl) {
  const current = new URL(currentUrl), $ = load(html);
  const route = (url) => {
    let path = url.pathname === "/index.php" ? url.searchParams.get("m") || "" : url.pathname.slice(1);
    if (url.pathname !== "/index.php") {
      try {
        path = decodeURIComponent(path);
      } catch {
        return null;
      }
    }
    const match = path.match(/^(vod-list-id-[0-9]+|vod-search)-pg-([0-9]+)-(.+)[.]html$/);
    if (!match) return null;
    const page = Number(match[2]);
    const suffix = match[1] === "vod-search" ? match[3] : match[3].replace(/-year-0-letter-/, "-year--letter-");
    return Number.isSafeInteger(page) && page > 0 ? { key: match[1] + "|" + suffix, page } : null;
  };
  const selected = route(current);
  if (!selected) return void 0;
  let last = 0;
  $("a[href]").each((_, node) => {
    const link = absoluteUrl($(node).attr("href"), currentUrl);
    if (!link || new URL(link).origin !== current.origin) return;
    const candidate = route(new URL(link));
    if (candidate?.key === selected.key) last = Math.max(last, candidate.page);
  });
  return last || void 0;
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, ["https://vip.wwgz.cn:5200/"], UA);
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const response = await client.get("/");
      return { class: CLASSES, filters: Object.fromEntries(CLASSES.map((item) => [item.type_id, filtersFor(item.type_id)])), list: cards(response.text, response.base, "home") };
    },
    category: async (request) => {
      const body = request.body || {}, filters = body.filters || {}, page = pageNumber(body.page), type = String(body.id || "1");
      if (!CLASSES.some((item) => item.type_id === type)) return paginate([], page, 30);
      const selected = filtersFor(type), values = {};
      for (const group of selected) values[group.key] = group.value.some((option) => option.v === String(filters[group.key] || "")) ? String(filters[group.key] || "") : "";
      const path = "/index.php?m=vod-list-id-" + (values.cateId || type) + "-pg-" + page + "-order--by-" + encodeURIComponent(values.by) + "-class-0-year-" + encodeURIComponent(values.year) + "-letter--area-" + encodeURIComponent(values.area) + "-lang-.html";
      const response = await client.get(path);
      return paginate(cards(response.text, response.base), page, 30, listPagecount(response.text, response.url));
    },
    search: async (request) => {
      const wd = String(request.body?.wd || "").trim(), page = pageNumber(request.body?.page);
      if (!wd) return paginate([], page, 24);
      const response = await client.get("/vod-search-pg-" + page + "-wd-" + encodeURIComponent(wd) + ".html");
      if (/缺少文件[：:][\s\S]*vod_search[.]html/i.test(response.text)) throw new Error("上游搜索页面模板缺失，暂不可用");
      return paginate(cards(response.text, response.base, "search"), page, 24, listPagecount(response.text, response.url));
    },
    detail: async (request) => {
      const list = [];
      for (const raw of ids(request.body?.id)) {
        const path = sitePath(decodeId(raw)?.path || raw, client.base);
        if (!/^\/(?:index\.php(?:\?[^#]*)?|vod-[^#]+\.html)$/.test(path)) continue;
        const response = await client.get(path), $ = load(response.text);
        const name = text($("section.page-bd h1 a").first().text() || $("h1").first().text());
        if (!name) throw new Error("未找到影片");
        const first = $(".numList ul li a[href]").first().attr("href"), playPath = sitePath(first, response.base), lines = [];
        const numberedPaths = new Map(), pathGroups = [];
        $(".numList ul").each((_, group) => {
          const links = [];
          $(group).find("a[href]").each((_2, node) => {
            const link = $(node), path2 = sitePath(link.attr("href"), response.base);
            if (!path2) return;
            links.push({ path: path2, name: text(link.text()) });
            const numbered = path2.match(/-sid-(\d+)-pid-(\d+)(?:[.-]|$)/) || path2.match(/-src-(\d+)-num-(\d+)(?:[.-]|$)/);
            if (numbered) numberedPaths.set(numbered[1] + "|" + numbered[2], path2);
          });
          if (links.length) pathGroups.push(links);
        });
        if (playPath) {
          const page = await client.get(playPath, {}, response.base), rawUrls = scriptValue(page.text, "mac_url"), froms = scriptValue(page.text, "mac_from").split("$$$");
          rawUrls.split("$$$").forEach((line, index) => {
            const episodes = line.split("#").map((item, episodeIndex) => {
              const divider = item.indexOf("$");
              if (divider <= 0) return null;
              const name2 = item.slice(0, divider), candidate = pathGroups[index]?.[episodeIndex];
              const episodePath = numberedPaths.get(index + 1 + "|" + (episodeIndex + 1)) || (candidate && text(name2) === candidate.name ? candidate.path : "");
              return { name: name2, id: { url: item.slice(divider + 1), ...episodePath ? { path: episodePath } : {} } };
            }).filter(Boolean);
            lines.push({ name: froms[index] || "线路" + (index + 1), episodes });
          });
        }
        list.push({ vod_id: encodeId({ path }), vod_name: name, vod_pic: picture($("section.page-hd").first(), response.base) || picture($(".vod_detail, .vod-detail, .detail-pic").first(), response.base), vod_content: text($("section.mod article p").text()), ...playFields(lines) });
      }
      return { list };
    },
    play: async (request) => {
      const raw = String(request.body?.id || ""), decoded = decodeId(raw), value = decoded?.url || raw;
      const page = decoded?.path ? absoluteUrl(decoded.path, client.base + "/") : "", header = { ...client.header(), ...page ? { Referer: page } : {} };
      let resolver = "";
      if (value.startsWith("dJj")) resolver = String(ctx.config?.parseUrl || "");
      else if (value.startsWith("aFHBRI09")) resolver = "https://api.wwgz.cn:520/webcloud/m3u8.php?url=";
      else if (value.startsWith("bFWBFI09Z7X3J1pHYeWlwlvocW")) resolver = "https://api.wwgz.cn:520/webcloud/nmm3.php?url=";
      if (resolver && absoluteUrl(resolver)) {
        const response = await client.external(resolver + encodeURIComponent(value), { headers: { ...header, Referer: resolver } });
        const parsed = response.text.match(/video\s*:\s*\{\s*url\s*:\s*[\x22']([^\x22']+)/) || response.text.match(/\burl\s*=\s*[\x22']([^\x22']+)/);
        if (parsed?.[1]) return playResult(parsed[1], header);
        throw new Error("播放解析接口未返回地址");
      }
      if (absoluteUrl(value)) return playResult(value, header);
      return { parse: 1, url: page, header, msg: page ? "该线路需要播放页嗅探或配置解析接口" : "该剧集缺少对应播放页，不能嗅探" };
    }
  };
  return { meta: { key: "bobo", name: "波波", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, CLASSES) };
}
export {
  configSchema,
  createSpider
};
