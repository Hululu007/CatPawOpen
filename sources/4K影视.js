import { createHash, randomBytes } from "node:crypto";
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
var configSchema = { url: { label: "站点地址", type: "text", default: "https://www.4kvms.com" } };
var classes = ["电影", "电视剧", "动漫", "综艺"].map((name, i) => ({ type_id: String(i + 1), type_name: name }));
var filterKeys = ["types", "areas", "years", "sort_by"];
var validSlug = (slug) => typeof slug === "string" && /^[a-z0-9]{1,40}$/i.test(slug);
var slugOf = (el) => el.attr("href")?.match(/^\/play\/([a-z0-9]{1,40})\/?$/i)?.[1];
var trim = (value) => String(value || "").replace(/\s+/g, " ").trim();
var vip = (el) => /\bVIP\b/i.test(el.text());
function parseFilters($) {
  const groups = filterKeys.map((key) => {
    const values = new Map();
    $('main a[href^="?"]').each((_, el) => {
      const value = new URLSearchParams($(el).attr("href")).get(key);
      const name = trim($(el).text());
      if (value && name && name !== "unknown") values.set(value, name);
    });
    return { key, name: "", init: "", value: [{ n: "全部", v: "" }, ...Array.from(values, ([v, n]) => ({ v, n }))] };
  }).filter((group) => group.value.length > 1);
  return Object.fromEntries(classes.map((c) => [c.type_id, groups]));
}
function cards($, url, page) {
  const results = new Map(), locked = new Set();
  $('a[href^="/play/"]').each((_, el) => {
    const card = $(el), id = slugOf(card), image = card.find("img[alt]").first();
    if (!id || !image.length) return;
    if (vip(card)) {
      locked.add(id);
      return;
    }
    const name = trim(image.attr("alt"));
    if (!name) return;
    const score = trim(card.text()).match(/^\d{1,2}\.\d$/)?.[0];
    const item = results.get(id) || { vod_id: id, vod_name: name, vod_pic: picture(image, url), vod_remarks: "" };
    if (score) item.vod_remarks = score + " 分";
    results.set(id, item);
  });
  for (const id of locked) results.delete(id);
  let end = page;
  $('a[href*="page="]').each((_, el) => {
    const target = new URL($(el).attr("href"), url), number = target.searchParams.get("page");
    if (target.pathname === new URL(url).pathname && /^\d{1,5}$/.test(number)) end = Math.max(end, Number(number));
  });
  return paginate([...results.values()], page, 30, end);
}
function parseEpisode(el) {
  const slug = slugOf(el), dataId = el.attr("dataid");
  if (!slug || !/^\d{1,16}$/.test(dataId) || vip(el)) return null;
  return { slug, dataId };
}
function detailOf($, base, slug) {
  const title = $("h1").first(), name = trim(title.text() || $("title").text().split(" - ")[0]);
  if (!name) return null;
  const groups = new Map();
  $("a[data-line][data-episode][dataid]").each((_, el) => {
    const anchor = $(el), id = parseEpisode(anchor);
    const line = Number(anchor.attr("data-line")), episode = Number(anchor.attr("data-episode"));
    if (!id || !Number.isInteger(line) || !Number.isInteger(episode)) return;
    if (!groups.has(line)) groups.set(line, new Map());
    groups.get(line).set(episode, id);
  });
  const lines = [...groups].sort(([a], [b]) => a - b).map(([line, entries]) => ({
    name: "4K专线" + line,
    episodes: [...entries].sort(([a], [b]) => a - b).map(([n, id]) => ({
      name: entries.size === 1 && n === 1 ? "正片" : "第" + String(n).padStart(2, "0") + "集",
      id
    }))
  }));
  if (!lines.length) return null;
  const info = trim(title.parent().children("div").first().text());
  return {
    vod_id: slug,
    vod_name: name,
    vod_pic: absoluteUrl($("[data-poster]").attr("data-poster") || $('meta[property="og:image"]').attr("content"), base),
    vod_content: trim($('meta[property="og:description"]').attr("content")),
    vod_year: info.match(/^\d{4}/)?.[0] || "",
    vod_area: info.match(/^\d{4}\s+(\S+)/)?.[1] || "",
    ...playFields(lines)
  };
}
var wasmPath = "/static/wasm/nbmovie_wasm_bg.d5d51939.wasm";
var wasmDigest = "d5d51939038a02b535ada73157fe845a46c7fc8e0d1aca7fc8b652f01a3fc10c";
async function playerModule(client) {
  const { data } = await client.get(wasmPath, { responseType: "arraybuffer", maxContentLength: 128 * 1024 });
  if (createHash("sha256").update(Buffer.from(data)).digest("hex") !== wasmDigest) throw new Error("播放组件版本不匹配");
  return WebAssembly.compile(data);
}
function playbackPath(module, $, episode, guest) {
  const win = {}, doc = {}, heap = new Map([[0, void 0]]);
  let next = 132;
  const add = (obj) => {
    heap.set(++next, obj);
    return next;
  };
  const view = () => new DataView(wasm.memory.buffer);
  const read = (ptr, len) => Buffer.from(wasm.memory.buffer, ptr, len).toString();
  const write = (text2) => {
    const bytes = Buffer.from(text2), ptr = wasm.__wbindgen_export(bytes.length, 1);
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length];
  };
  const windowRef = () => add(win);
  const imports = {
    __wbg___wbindgen_is_undefined: (id) => heap.get(id) === void 0,
    __wbindgen_object_drop_ref: (id) => {
      heap.delete(id);
    },
    __wbindgen_object_clone_ref: (id) => add(heap.get(id)),
    __wbg_static_accessor_GLOBAL: windowRef,
    __wbg_static_accessor_GLOBAL_THIS: windowRef,
    __wbg_static_accessor_WINDOW: windowRef,
    __wbg_static_accessor_SELF: windowRef,
    __wbg_instanceof_Window: (id) => heap.get(id) === win,
    __wbg_document: (id) => heap.get(id) === win ? add(doc) : 0,
    __wbg_getElementById: (id, ptr, len) => {
      const name = read(ptr, len);
      if (heap.get(id) !== doc || !/^[\w-]+$/.test(name)) return 0;
      const meta = $("meta#" + name).first();
      return meta.length ? add(meta) : 0;
    },
    __wbg_instanceof_HtmlMetaElement: (id) => heap.get(id)?.is?.("meta") || false,
    __wbg_content: (out2, id) => {
      const [ptr, len] = write(heap.get(id).attr("content") || "");
      view().setInt32(out2, ptr, true);
      view().setInt32(out2 + 4, len, true);
    },
    __wbg_now: Date.now,
    __wbg___wbindgen_throw: () => {
      throw new Error("播放组件调用失败");
    }
  };
  const bindings = Object.fromEntries(WebAssembly.Module.imports(module).map(({ name }) => [name, imports[name.replace(/_[a-f0-9]{16}$/, "")]]));
  const wasm = new WebAssembly.Instance(module, { "./nbmovie_wasm_bg.js": bindings }).exports;
  const out = wasm.__wbindgen_add_to_stack_pointer(-16);
  wasm.build_play_url(out, ...write(episode.dataId), ...write(episode.slug), ...write("1080"), ...write(guest));
  return read(view().getInt32(out, true), view().getInt32(out + 4, true));
}
function bestQuality(qualities) {
  const options = array(qualities).filter((item) => item && !item.locked && absoluteUrl(item.url)).sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));
  if (!options.length) throw new Error("未找到游客可用的清晰度");
  return options[0].url;
}
function createSpider(ctx = {}) {
  const client = createWebClient(ctx, [configSchema.url.default], MOBILE_UA);
  let player;
  async function browse(body, search = false) {
    const page = pageNumber(body.page), params = new URLSearchParams();
    if (search) {
      if (!trim(body.wd)) return paginate([], page, 30);
      params.set("q", trim(body.wd));
    } else {
      params.set("classify", classes.find((c) => c.type_id === String(body.id))?.type_id || "1");
      for (const key of filterKeys) {
        const value = trim(body.filters?.[key]);
        if (!value) continue;
        params.set(key, value);
        if (key === "sort_by") params.set("order", "desc");
      }
    }
    if (page > 1) params.set("page", String(page));
    const { text: text2, url } = await client.get((search ? "/search?" : "/filter?") + params);
    return cards(load(text2), url, page);
  }
  const handlers = {
    init: async () => ({}),
    async home() {
      const { text: text2, url } = await client.get("/filter");
      const $ = load(text2);
      return { class: classes, filters: parseFilters($), list: cards($, url, 1).list };
    },
    category: ({ body }) => browse(body),
    search: ({ body }) => browse(body, true),
    async detail({ body }) {
      const list = [];
      for (const slug of ids(body.id).filter(validSlug)) {
        const { text: text2, base } = await client.get("/play/" + slug);
        const item = detailOf(load(text2), base, slug);
        if (item) list.push(item);
      }
      return list.length ? { list } : { list, msg: "未找到公开的剧集" };
    },
    async play({ body }) {
      const episode = decodeId(body.id);
      if (!validSlug(episode?.slug) || !/^\d{1,16}$/.test(episode.dataId)) throw new Error("播放标识无效");
      const { text: text2, base } = await client.get("/play/" + episode.slug);
      const $ = load(text2);
      const found = $("a[data-line][dataid]").toArray().some((el) => {
        const item = parseEpisode($(el));
        return item?.slug === episode.slug && item.dataId === episode.dataId;
      });
      if (!found) throw new Error("未找到公开的剧集");
      const guest = text2.match(/\buserlink:\s*'([^']*)'/)?.[1] || "0";
      player ||= playerModule(client).catch((error) => {
        player = null;
        throw error;
      });
      const url = new URL(playbackPath(await player, $, episode, guest), base);
      if (url.origin !== new URL(base).origin) throw new Error("播放接口地址无效");
      url.searchParams.set("session_id", randomBytes(16).toString("hex"));
      url.searchParams.set("switches", "0");
      const response = json((await client.get(url.pathname + url.search, { maxRedirects: 0 }, base)).data);
      return { parse: 0, url: bestQuality(response?.data?.quality_urls), header: client.header(base) };
    }
  };
  return { meta: { key: "kvms", name: "4K影视", type: 3 }, api: async (fastify) => registerWebRoutes(fastify, handlers, ctx, classes) };
}
export {
  bestQuality,
  configSchema,
  createSpider
};
