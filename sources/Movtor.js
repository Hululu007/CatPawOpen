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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://vipmov.cc" } };
var classes = [
  { type_id: "pub_date", type_name: "最新" },
  { type_id: "scores.hot24h", type_name: "最热" },
  { type_id: "vote_count", type_name: "评分人数" },
  { type_id: "last_id", type_name: "最近入库" }
];
var filterKeys = ["class", "area", "year"];
var validId = (id) => typeof id === "string" && /^[a-zA-Z0-9]{1,64}$/.test(id);
var trim = (value) => String(value || "").replace(/\s+/g, " ").trim();
function filters($, base) {
  const groups = filterKeys.map((key) => {
    const values = new Set();
    $('a[href^="/movie?"]').each((_, el) => {
      const value = new URL($(el).attr("href"), base).searchParams.get(key);
      if (value) values.add(value);
    });
    return { key, name: "", init: "", value: [{ n: "全部", v: "" }, ...Array.from(values, (v) => ({ n: v, v }))] };
  }).filter((group) => group.value.length > 1);
  return Object.fromEntries(classes.map((c) => [c.type_id, groups]));
}
function readList($, base, page, path) {
  const items = [];
  $("[data-vid]").each((_, el) => {
    const card = $(el), id = card.attr("data-vid");
    if (!validId(id)) return;
    const link = card.find('a[href="/movie/' + id + '/"]').first();
    const name = trim(link.attr("title") || link.find("img").attr("alt"));
    const year = trim(card.find("span").filter((_2, span) => /^\d{4}$/.test($(span).text().trim())).first().text());
    const quality = card.text().match(/\b(?:4K|\d{3,4}p)\b/i)?.[0];
    items.push({
      vod_id: id,
      vod_name: name,
      vod_pic: picture(link, base),
      vod_year: year,
      vod_remarks: [year, quality].filter(Boolean).join(" · ")
    });
  });
  let end = page;
  $('a[href*="page="]').each((_, el) => {
    const url = new URL($(el).attr("href"), base), value = url.searchParams.get("page");
    if (url.pathname === path && /^\d{1,6}$/.test(value)) end = Math.max(end, Number(value) + 1);
  });
  return paginate(uniqueItems(items), page, 24, end);
}
function parseMovie($, base, id) {
  const title = $("h1").first();
  const name = trim(title.text() || $("title").text().split(" 免费在线观看")[0]);
  if (!name || !title.length && !$.html().includes("playUrl")) return null;
  const tags = title.siblings("div").children("span").map((_, span) => trim($(span).text())).get();
  const credits = (key) => $('a[href^="/movie?' + key + '="]').map((_, el) => trim($(el).text())).get().join("、");
  const description = $('div:contains("剧情简介")').filter((_, el) => trim($(el).text()) === "剧情简介").next("p").first();
  return {
    vod_id: id,
    vod_name: name,
    vod_pic: absoluteUrl($('meta[property="og:image"]').attr("content") || "/img/id/" + id + ".jpg", base),
    vod_year: tags[0] || "",
    type_name: tags[1] || "",
    vod_area: tags[2] || "",
    vod_actor: credits("actor"),
    vod_director: credits("director"),
    vod_content: trim(description.text() || $('meta[property="og:description"]').attr("content")),
    ...playFields([{ name: "Movtor", episodes: [{ name: "正片", id }] }])
  };
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, [configSchema.url.default], MOBILE_UA);
  async function browse(body, search = false) {
    const page = pageNumber(body.page);
    const path = search ? "/search" : "/movie";
    const params = new URLSearchParams();
    if (search) {
      if (!trim(body.wd)) return paginate([], page);
      params.set("name", trim(body.wd));
    } else {
      params.set("sort_field", classes.find((c) => c.type_id === body.id)?.type_id || classes[0].type_id);
      for (const key of filterKeys) {
        const value = trim(body.filters?.[key]);
        if (value) params.set(key, value);
      }
    }
    params.set("page", String(page - 1));
    const { text: text2, base } = await client.get(path + "?" + params);
    const result = readList(load(text2), base, page, path);
    if (search) {
      const normalize = (name) => name.toLowerCase().replace(/[\s·:：-]/g, "");
      const keyword = normalize(trim(body.wd));
      result.list = result.list.filter((item) => normalize(item.vod_name).includes(keyword));
    }
    return result;
  }
  const handlers = {
    init: async () => ({}),
    async home() {
      const { text: text2, base } = await client.get("/movie?sort_field=pub_date");
      const $ = load(text2);
      return { class: classes, filters: filters($, base), list: readList($, base, 1, "/movie").list };
    },
    category: ({ body }) => browse(body),
    search: ({ body }) => browse(body, true),
    async detail({ body }) {
      const list = [];
      for (const id of ids(body.id).filter(validId)) {
        const { text: text2, base } = await client.get("/movie/" + id + "/");
        const movie = parseMovie(load(text2), base, id);
        if (movie) list.push(movie);
      }
      return { list };
    },
    async play({ body }) {
      const id = decodeId(body.id);
      if (!validId(id)) throw new Error("播放标识无效");
      const { text: text2, base } = await client.get("/movie/" + id + "/");
      const value = text2.match(/\bplayUrl\s*:\s*("(?:[^"\\]|\\.)*")/);
      const url = value && absoluteUrl(JSON.parse(value[1]), base);
      if (!url) throw new Error("未找到可播放的正片");
      const target = new URL(url);
      const format = target.origin === new URL(base).origin && target.pathname === "/api/video/play" ? target.searchParams.get("format") : target.pathname.split(".").pop();
      if (!/^(m3u8|mp4)$/i.test(format)) throw new Error("播放地址格式无效");
      return { parse: 0, url, format, header: client.header(base) };
    }
  };
  return { meta: { key: "movtor", name: "Movtor", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, classes) };
}
export {
  configSchema,
  createSpider
};
