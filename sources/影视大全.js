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
function playFields(lines) {
  const usable = array(lines).map((line, index) => ({
    name: cleanName(line.name || "线路" + (index + 1)),
    episodes: array(line.episodes).filter((episode) => episode.id).map((episode, number) => cleanName(episode.name || "第" + (number + 1) + "集") + "$" + encodeId(episode.id))
  })).filter((line) => line.episodes.length);
  return { vod_play_from: usable.map((line) => line.name).join("$$$"), vod_play_url: usable.map((line) => line.episodes.join("#")).join("$$$") };
}
function picture(element, base) {
  const direct2 = element.attr("data-bg") || element.attr("data-original");
  if (direct2 && !/logo_placeholder|data:image/i.test(direct2)) return absoluteUrl(direct2, base);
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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://yingshidaquan.top" } };
var classes = [
  { type_id: "latest", type_name: "最新" },
  { type_id: "hot_tv", type_name: "热播电视剧" },
  { type_id: "hot_movie", type_name: "热播电影" },
  { type_id: "hot_show", type_name: "热播综艺" }
];
var validKey = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
var direct = (value) => typeof value === "string" && !!absoluteUrl(value) && /\.(?:m3u8|mp4)$/i.test(new URL(value).pathname);
function linesOf(movie) {
  const seen = new Set();
  return String(movie.vod_play_url || "").split("$$$").map((line) => {
    const episodes = [];
    for (const item of line.split("#")) {
      const pos = item.indexOf("$");
      const url = item.slice(pos + 1).trim();
      if (!direct(url) || seen.has(url)) continue;
      seen.add(url);
      episodes.push({ name: pos < 0 ? "" : item.slice(0, pos), id: url });
    }
    return { episodes };
  }).filter((line) => line.episodes.length);
}
function results(data, base, page, search) {
  const groups = new Map();
  for (const v of array(data.list)) {
    const id = String(v.vod_id || ""), source = v._source_key || "ffzy", name = String(v.vod_name || "").trim();
    if (!validKey(id) || !validKey(source) || !name) continue;
    if (search && (source === "ziying" || v.vod_play_url) && !linesOf(v).length) continue;
    const year = String(v.vod_year || "");
    const key = search ? JSON.stringify([name, year]) : source + ":" + id;
    if (!groups.has(key)) groups.set(key, {
      refs: [],
      vod_name: name,
      vod_pic: absoluteUrl(v.vod_pic, base),
      vod_year: year,
      vod_remarks: v.vod_remarks || ""
    });
    const refs = groups.get(key).refs;
    if (refs.length < 3 && !refs.some((ref) => ref.source === source)) refs.push({ id, source });
  }
  const list = [...groups.values()].map(({ refs, ...card }) => ({ ...card, vod_id: encodeId({ refs }) }));
  return { ...paginate(list, page, Number(data.limit) || 20, Number(data.pagecount)), total: Number(data.total) || 0 };
}
function hotList(html, base, index) {
  const $ = load(html), list = [];
  $(".hot-rec").eq(index).find("a.hot-rec-card[href]").each((_, el) => {
    const link = $(el), href = absoluteUrl(link.attr("href"), base);
    if (!href) return;
    const title = new URL(href).searchParams.get("q")?.trim();
    if (!title) return;
    list.push({
      vod_id: encodeId({ title }),
      vod_name: title,
      vod_pic: picture(link, base),
      vod_remarks: link.find(".hot-rec-badge").text().trim()
    });
  });
  return uniqueItems(list);
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, [configSchema.url.default]);
  const api = async (params) => json((await client.get("/api_proxy.php?" + new URLSearchParams(params))).data);
  async function query(page, wd) {
    const data = await api(wd ? { do: "search", wd, page } : { do: "list", page });
    return results(data, client.base, page, Boolean(wd));
  }
  async function details(id) {
    let ref = decodeId(id);
    if (typeof ref?.title === "string" && ref.title.length && ref.title.length < 200) {
      const matches = (await query(1, ref.title)).list;
      ref = decodeId(matches.find((card) => card.vod_name === ref.title)?.vod_id);
    }
    const refs = array(ref?.refs).slice(0, 3).filter((v) => validKey(v?.id) && validKey(v.source));
    const responses = await Promise.allSettled(refs.map((v) => api({ do: "detail", id: v.id, source: v.source })));
    const lines = [], seen = new Set();
    let movie;
    for (const { value } of responses) {
      if (!value?.vod_id || !value.vod_name || movie && movie.vod_name !== value.vod_name) continue;
      for (const line of linesOf(value)) {
        if (seen.has(line.episodes[0].id)) continue;
        seen.add(line.episodes[0].id);
        movie ||= value;
        lines.push({ name: "影视大全专线" + (lines.length + 1), ...line });
      }
    }
    if (!movie) return null;
    return {
      vod_id: id,
      vod_name: movie.vod_name,
      vod_pic: absoluteUrl(movie.vod_pic, client.base),
      vod_remarks: movie.vod_remarks || "",
      vod_year: movie.vod_year || "",
      vod_area: movie.vod_area || "",
      vod_actor: movie.vod_actor || "",
      vod_director: movie.vod_director || "",
      type_name: movie.type_name || "",
      vod_content: text(movie.vod_content || movie.vod_blurb),
      ...playFields(lines)
    };
  }
  const handlers = {
    init: async () => ({}),
    home: async () => ({ class: classes, filters: {}, list: (await query(1)).list }),
    async category({ body }) {
      const page = pageNumber(body.page), index = classes.findIndex((c) => c.type_id === body.id);
      if (index < 1) return query(page);
      if (page > 1) return paginate([], page, 12);
      const { text: text2, base } = await client.get("/");
      const list = hotList(text2, base, index - 1);
      return { ...paginate(list, 1, 12, 1), total: list.length };
    },
    async search({ body }) {
      const wd = String(body.wd || "").trim(), page = pageNumber(body.page);
      return wd ? query(page, wd) : paginate([], page, 20);
    },
    async detail({ body }) {
      const list = [];
      for (const id of ids(body.id)) {
        const item = await details(id);
        if (item) list.push(item);
      }
      return list.length ? { list } : { list, msg: "未找到匹配的直链剧集" };
    },
    async play({ body }) {
      const url = decodeId(body.id);
      if (!direct(url)) throw new Error("播放地址无效");
      return { parse: 0, url, header: { "User-Agent": WEB_UA } };
    }
  };
  return { meta: { key: "ysdq", name: "影视大全", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, classes) };
}
export {
  configSchema,
  createSpider
};
