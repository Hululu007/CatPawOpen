import axios from "axios";
import { load } from "cheerio";
var DEFAULT_HOST = "https://www.88kanqiu.tw";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
var CLASSES = [
  { type_id: "all", type_name: "全部直播" },
  { type_id: "1", type_name: "篮球直播" },
  { type_id: "8", type_name: "足球直播" },
  { type_id: "21", type_name: "其他直播" }
];
var FILTER_VALUES = {
  1: [["NBA", "1"], ["CBA", "2"], ["篮球综合", "4"], ["纬来体育", "21"]],
  8: [
    ["英超", "8"],
    ["西甲", "9"],
    ["意甲", "10"],
    ["欧冠", "12"],
    ["欧联", "13"],
    ["德甲", "14"],
    ["法甲", "15"],
    ["欧国联", "16"],
    ["足总杯", "27"],
    ["国王杯", "33"],
    ["中超", "7"],
    ["亚冠", "11"],
    ["足球综合", "23"],
    ["欧协联", "28"],
    ["美职联", "26"]
  ]
};
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var cleanName = (value) => String(value || "").replace(/[$#]/g, " ").trim();
var configSchema = { baseUrl: { label: "站点地址", type: "text", default: DEFAULT_HOST } };
function publicUrl(value, base) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw, base);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}
var mediaFormat = (url) => {
  try {
    const ext = new URL(url).pathname.match(/\.(m3u8|flv|mp4)$/i)?.[1]?.toLowerCase();
    return ext === "m3u8" ? "hls" : ext || "";
  } catch {
    return "";
  }
};
function createFilters() {
  return Object.fromEntries(Object.entries(FILTER_VALUES).map(([key, values]) => [key, [{
    key: "cateId",
    name: "类型",
    init: "",
    value: [{ n: "全部", v: "" }, ...values.map(([n, v]) => ({ n, v }))]
  }]]));
}
function decodeMatchId(value) {
  const id = String(value || "").trim(), match = id.match(/^(?:sports88_)?([1-9]\d{0,19})$/);
  if (match) return { id: match[1] };
  if (!id.startsWith("sports88_upcoming_") || id.length > 8192) return null;
  try {
    const card = JSON.parse(Buffer.from(id.slice(18), "base64url").toString("utf8"));
    return card && typeof card.name === "string" && card.name.length <= 500 && typeof card.picture === "string" && card.picture.length <= 2048 && typeof card.remarks === "string" && card.remarks.length <= 500 ? { upcoming: true, card } : null;
  } catch {
    return null;
  }
}
function parseMatches(html, host = DEFAULT_HOST) {
  const $ = load(String(html || "")), list = [], seen = new Set();
  $(".list-group-item").each((_index, element) => {
    const item = $(element), live = item.find("a.btn.btn-primary[href]").first();
    const anchor = live.length ? live : item.find('a[href*="/live/"]').first();
    const time = item.find(".category-game-time").text().trim(), game = item.find(".game-type").text().trim();
    const teams = item.find(".team-name").map((_i, team) => $(team).text().trim()).get().filter(Boolean);
    const name = [time, game, teams.length >= 2 ? teams[0] + " vs " + teams.at(-1) : ""].filter(Boolean).join(" ");
    if (!name) return;
    const image = item.find("img").first(), pic = publicUrl(image.attr("data-src") || image.attr("data-original") || image.attr("src") || "", host);
    let id = "", remarks = anchor.text().trim() || time || "未开赛";
    const url = anchor.length ? publicUrl(anchor.attr("href"), host) : "";
    if (url && new URL(url).origin === new URL(host).origin) {
      const match = new URL(url).pathname.match(/^\/live\/([1-9]\d{0,19})\/(?:play|source)\/?$/);
      if (match) id = "sports88_" + match[1];
    }
    if (!id) id = "sports88_upcoming_" + Buffer.from(JSON.stringify({ name, picture: pic, remarks }), "utf8").toString("base64url");
    if (seen.has(id)) return;
    seen.add(id);
    list.push({ live: live.length > 0, card: {
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_remarks: live.length ? anchor.text().trim() || "直播中" : remarks,
      style: { type: "rect", ratio: 1.78 }
    } });
  });
  return list.sort((a, b) => Number(b.live) - Number(a.live)).map((item) => item.card);
}
function decodeSource(value) {
  if (value && typeof value === "object" && Array.isArray(value.links)) return value;
  if (typeof value !== "string") return null;
  for (const text of [value.slice(6, -2), value.slice(6), value]) {
    try {
      const data = JSON.parse(Buffer.from(text, "base64").toString("utf8"));
      if (data && Array.isArray(data.links)) return data;
    } catch {
    }
  }
  return null;
}
function publicLines(items, host = DEFAULT_HOST) {
  const lines = [], seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || Number(item.shareLock || item.sharelock) > 0) continue;
    const wrapper = publicUrl(item.url, host);
    if (!wrapper) continue;
    let url = wrapper, wrapped = false;
    if (!mediaFormat(url)) {
      const page = new URL(wrapper), parameter = page.searchParams.get("url") || page.searchParams.get("liveUrl");
      if (!parameter) continue;
      url = publicUrl(parameter);
      wrapped = true;
    }
    if (!mediaFormat(url) || seen.has(url)) continue;
    seen.add(url);
    lines.push({ name: cleanName(item.name) || "线路" + (lines.length + 1), url, referer: wrapped ? wrapper : "", format: mediaFormat(url) });
  }
  const rank = (line) => {
    const name = line.name.toLowerCase().replace(/\s/g, "");
    const index = ["d1", "c5", "c4", "b1", "b2"].findIndex((value) => name.includes(value));
    return index < 0 ? 10 : index;
  };
  return lines.sort((a, b) => rank(a) - rank(b));
}
function hasMediaSignature(bytes) {
  return bytes.subarray(0, 3).toString("ascii") === "FLV" || ["ftyp", "styp", "moof", "moov"].includes(bytes.subarray(4, 8).toString("ascii")) || bytes.length > 188 && bytes[0] === 71 && bytes[188] === 71;
}
async function probeMedia(http, line, header, timeout = 4e3) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
  async function read(url, limit) {
    let stream;
    try {
      const response = await http.get(url, {
        headers: { ...header, Range: "bytes=0-" + (limit - 1) },
        responseType: "stream",
        timeout,
        signal: controller.signal,
        maxRedirects: 3
      });
      stream = response.data;
      if (![200, 206].includes(response.status) || /text\/html|application\/json/i.test(String(response.headers?.["content-type"] || ""))) return null;
      const chunks = [];
      let length = 0;
      for await (const chunk of stream) {
        const bytes = Buffer.from(chunk).subarray(0, limit - length);
        chunks.push(bytes);
        length += bytes.length;
        if (length >= limit) break;
      }
      return { bytes: Buffer.concat(chunks), url: response.request?.res?.responseUrl || url };
    } finally {
      stream?.destroy?.();
    }
  }
  try {
    let url = line.url;
    for (let depth = 0; depth < 3; depth++) {
      const response = await read(url, line.format === "hls" ? 65536 : 1024);
      if (!response?.bytes.length) return false;
      if (line.format !== "hls") return hasMediaSignature(response.bytes);
      const text = response.bytes.toString("utf8").replace(/^\uFEFF/, "").trimStart();
      if (!text.startsWith("#EXTM3U")) return false;
      const links = text.split(/\r?\n/).map((value) => value.trim()).filter((value) => value && !value.startsWith("#"));
      if (!links.length) return false;
      if (text.includes("#EXT-X-STREAM-INF")) {
        url = publicUrl(links[0], response.url);
        if (!url) return false;
        continue;
      }
      const segmentUrl = publicUrl(links.at(-1), response.url);
      if (!segmentUrl) return false;
      const segment = await read(segmentUrl, 1024);
      return Boolean(segment && hasMediaSignature(segment.bytes));
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios, configured = new URL(String(ctx.config?.baseUrl || DEFAULT_HOST).trim());
  if (!/^https?:$/.test(configured.protocol) || configured.username || configured.password || configured.search || configured.hash) throw new Error("88看球站点地址无效");
  const host = configured.origin, header = { "User-Agent": USER_AGENT, Accept: "*/*", "Accept-Language": "zh-CN,zh;q=0.9", Referer: host + "/" };
  const categories = new Map(), cards = new Map(), sources = new Map(), pending = new Map();
  async function get(path, headers = header, html = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return (await http.get(host + path, {
          headers,
          timeout: 9e3,
          maxContentLength: 3 * 1024 * 1024,
          responseType: html ? "text" : "json",
          ...html ? { transformResponse: [(value) => value] } : {}
        })).data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) {
          throw Object.assign(new Error("88看球公开接口暂不可用"), { statusCode: error.response?.status === 403 ? 403 : 502 });
        }
      }
    }
  }
  async function category(id, selected) {
    const path = selected ? "/match/" + selected + "/live" : id === "all" ? "/" : "/match/" + id + "/live";
    const cached = categories.get(path);
    if (cached && Date.now() - cached.at < 60 * 1e3) return cached.list;
    if (!pending.has(path)) pending.set(path, get(path, header, true).then((html) => {
      const list = parseMatches(html, host);
      categories.set(path, { list, at: Date.now() });
      for (const card of list) {
        cards.delete(card.vod_id);
        cards.set(card.vod_id, card);
      }
      while (cards.size > 500) cards.delete(cards.keys().next().value);
      return list;
    }).finally(() => {
      pending.delete(path);
    }));
    return pending.get(path);
  }
  async function matchSources(id, refresh = false) {
    const cached = sources.get(id);
    if (!refresh && cached && Date.now() - cached.at < 30 * 1e3) return cached.lines;
    const key = "source:" + id;
    if (!pending.has(key)) pending.set(key, get("/live/" + id + "/source", {
      ...header,
      Referer: host + "/live/" + id + "/play",
      Origin: host,
      "X-Requested-With": "XMLHttpRequest"
    }).then((value) => {
      const data = decodeSource(value?.data ?? value);
      if (!data) throw Object.assign(new Error("88看球公开线路数据无效"), { statusCode: 502 });
      const lines = publicLines(data.links, host);
      sources.set(id, { lines, at: Date.now() });
      if (sources.size > 100) sources.delete(sources.keys().next().value);
      return lines;
    }).finally(() => {
      pending.delete(key);
    }));
    return pending.get(key);
  }
  async function matchCard(id) {
    const key = "sports88_" + id;
    if (cards.has(key)) return cards.get(key);
    const html = await get("/live/" + id + "/play", header, true), $ = load(String(html || ""));
    const teams = $(".game-info-container .team-name").map((_i, element) => $(element).text().trim()).get().filter(Boolean);
    const name = teams.length >= 2 ? teams[0] + " vs " + teams[1] : $("title").text().replace(/_线上看.*$/, "").trim() || "赛事直播";
    return { vod_id: key, vod_name: name, vod_pic: publicUrl($(".game-info-container img").first().attr("src") || "", host), style: { type: "rect", ratio: 1.78 } };
  }
  const pageResult = (list, page) => ({ page, pagecount: 1, limit: list.length || 20, total: list.length, list: page === 1 ? list : [] });
  const playHeader = (line, id) => {
    const referer = line.referer || host + "/live/" + id + "/play";
    return { ...header, Referer: referer, Origin: new URL(referer).origin };
  };
  return {
    meta: { key: "sports88", name: "88看球", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        categories.clear();
        cards.clear();
        sources.clear();
        return {};
      });
      fastify.post("/home", async () => ({ class: CLASSES, filters: createFilters(), list: await category("all", "") }));
      fastify.post("/category", async (request) => {
        const body = request.body || {}, page = pageNumber(body.page || body.pg), id = String(body.id || body.tid || "all");
        const selected = String((body.filters || body.extend || body.ext || {}).cateId || "");
        if (!CLASSES.some((item) => item.type_id === id) || selected && !(FILTER_VALUES[id] || []).some(([, value]) => value === selected)) return pageResult([], page);
        if (page > 1) return pageResult([], page);
        return pageResult(await category(id, selected), page);
      });
      fastify.post("/detail", async (request) => {
        const input = request.body?.id, ids = Array.isArray(input) ? input.slice(0, 4) : [input], list = [];
        for (const value of ids) {
          const reference = decodeMatchId(value);
          if (!reference) continue;
          if (reference.upcoming) {
            list.push({
              vod_id: String(value),
              vod_name: reference.card.name,
              vod_pic: reference.card.picture,
              vod_remarks: "未开赛",
              vod_content: reference.card.remarks,
              vod_play_from: "",
              vod_play_url: ""
            });
            continue;
          }
          const card = await matchCard(reference.id), lines = await matchSources(reference.id);
          list.push({
            ...card,
            type_name: "体育直播",
            vod_content: card.vod_name,
            vod_remarks: lines.length ? "直播中" : "暂无公开直链",
            vod_play_from: lines.length ? "88看球" : "",
            vod_play_url: lines.length ? "直播间$" + card.vod_id : ""
          });
        }
        return { list };
      });
      fastify.post("/search", async (request) => {
        const body = request.body || {}, page = pageNumber(body.page || body.pg), keyword = String(body.wd || "").trim().toLowerCase();
        if (!keyword || page > 1) return pageResult([], page);
        return pageResult((await category("all", "")).filter((card) => card.vod_name.toLowerCase().includes(keyword)), page);
      });
      fastify.post("/play", async (request) => {
        const reference = decodeMatchId(request.body?.id);
        if (!reference || reference.upcoming) return { parse: 0, url: "", header, extra: { nodanmu: true } };
        const lines = await matchSources(reference.id, true), deadline = Date.now() + 18 * 1e3;
        for (const line of lines.slice(0, 6)) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          const headers = playHeader(line, reference.id);
          if (await probeMedia(http, line, headers, Math.min(4e3, remaining))) {
            return { parse: 0, url: line.url, format: line.format, header: headers, line: line.name, extra: { nodanmu: true } };
          }
        }
        throw Object.assign(new Error("88看球暂无可用的公开直播线路"), { statusCode: 502 });
      });
    }
  };
}
var sports88_default = createSpider;
export {
  configSchema,
  createFilters,
  createSpider,
  decodeMatchId,
  decodeSource,
  sports88_default as default,
  hasMediaSignature,
  parseMatches,
  probeMedia,
  publicLines
};
