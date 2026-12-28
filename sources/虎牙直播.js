import axios from "axios";
import { load } from "cheerio";
import { createDecipheriv, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
var resolvePublicServerBaseUrl = (request, options = {}) => {
  const includePrefix = options.includePrefix !== false;
  const forwardedHost = String(request.headers?.["x-forwarded-host"] || "").split(",")[0].trim();
  const host = forwardedHost || String(request.headers?.host || "").split(",")[0].trim();
  const forwardedProto = String(request.headers?.["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = forwardedProto || String(request.protocol || "").trim() || (request.socket?.encrypted ? "https" : "http");
  const prefix = includePrefix ? String(request.server?.prefix || "").replace(/\/$/, "") : "";
  if (host) return `${proto}://${host}${prefix}`;
  const address = request.server?.address?.();
  if (address?.url) return `${String(address.url).replace(/\/$/, "")}${prefix}`;
  if (address?.port) return `http://127.0.0.1:${address.port}${prefix}`;
  return prefix || "";
};
var USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36";
var PROTOCOL_KEY = Buffer.from("0123456789abcdef", "utf8");
var CLASSES = [
  { type_id: "1", type_name: "网游竞技" },
  { type_id: "2", type_name: "单机游戏" },
  { type_id: "8", type_name: "娱乐天地" },
  { type_id: "3", type_name: "手游休闲" }
];
var FILTER_VALUES = {
  1: [["英雄联盟", "1"], ["CS2", "862"], ["无畏契约", "5937"], ["云顶之弈", "5485"], ["穿越火线", "4"], ["炉石传说", "393"], ["DOTA2", "7"], ["地下城与勇士", "2"], ["魔兽争霸3", "4615"], ["魔兽世界", "8"], ["坦克世界", "802"], ["网游竞技", "100023"]],
  2: [["天天吃鸡", "2793"], ["主机游戏", "100032"], ["黑神话：悟空", "6111"], ["我的世界", "1732"], ["方舟", "1997"], ["逃离塔科夫", "3493"], ["永劫无间", "6219"], ["单机热游", "100002"], ["Apex英雄", "5011"], ["博德之门3", "6147"]],
  8: [["户外", "2165"], ["星秀", "1663"], ["原创", "6861"], ["体育", "2356"], ["一起看", "2135"], ["交友", "4079"], ["二次元", "2633"], ["颜值", "2168"], ["娱乐", "100022"], ["音乐", "3793"], ["科技", "2408"]],
  3: [["王者荣耀", "2336"], ["无畏契约：源能行动", "62639"], ["三角洲行动", "9449"], ["和平精英", "3203"], ["金铲铲之战", "7185"], ["综合手游", "100029"], ["英雄联盟手游", "6203"], ["DNF手游", "4921"], ["原神", "5489"], ["崩坏：星穹铁道", "7349"], ["明日方舟", "4925"], ["绝区零", "7711"]]
};
var configSchema = {
  apiBase: { label: "直播解析接口", type: "text", default: "http://dh.baicanuc.cn:3000", description: "参考源使用的公共解析服务；支持填写同协议接口地址。" }
};
var cleanName = (value) => String(value || "").replace(/[$#]/g, " ").trim();
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var roomId = (value) => {
  const id = String(value || "").replace(/^huya_/, "");
  return /^\d{1,20}$/.test(id) ? id : "";
};
var mediaUrl = (value) => {
  try {
    const url = new URL(String(value || ""));
    return /^https?:$/.test(url.protocol) && /\.(?:flv|m3u8|mp4)$/i.test(url.pathname) ? url.href : "";
  } catch {
    return "";
  }
};
function decryptRelayResponse(value) {
  let text = String(value || "").trim();
  if (text.startsWith('"')) text = JSON.parse(text);
  if (typeof text !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error("虎牙解析数据格式无效");
  const decipher = createDecipheriv("aes-128-ecb", PROTOCOL_KEY, null);
  const decoded = Buffer.concat([decipher.update(Buffer.from(text, "base64")), decipher.final()]).toString("utf8");
  const data = JSON.parse(decoded);
  if (!data || typeof data !== "object" || !data.roomInfo || !Array.isArray(data.data)) throw new Error("虎牙解析数据缺少房间信息");
  return data;
}
function createFilters() {
  return Object.fromEntries(Object.entries(FILTER_VALUES).map(([key, values]) => [key, [{
    key: "type",
    name: "",
    init: values[0][1],
    value: values.map(([n, v]) => ({ n, v }))
  }]]));
}
function liveCard(item) {
  const pic = String(item.sScreenshot || "").trim();
  return {
    vod_id: "huya_" + item.lProfileRoom,
    vod_name: String(item.sIntroduction || item.sNick || ""),
    vod_pic: pic.startsWith("//") ? "https:" + pic : pic,
    vod_remarks: String(item.sNick || "直播"),
    style: { type: "rect", ratio: 1.78 }
  };
}
function searchRoomId(anchor) {
  const match = String(anchor.attr("href") || "").match(/^(?:(?:https?:)?\/\/(?:www\.)?huya\.com)?\/(\d{1,20})\/?(?:[?#].*)?$/i);
  return match?.[1];
}
function parseSearch(html) {
  const $ = load(String(html || "")), list = [], seen = new Set();
  function add(item, anchor, title) {
    const id = searchRoomId(anchor), nick = item.find(".nick").first().text().trim();
    if (!id || seen.has(id) || !title && !nick) return;
    const img = item.find("img").first();
    seen.add(id);
    list.push(liveCard({ lProfileRoom: id, sIntroduction: title, sNick: nick, sScreenshot: img.attr("data-original") || img.attr("src") }));
  }
  $(".game-live-item").not(".search-video-list .game-live-item").each((_index, element) => {
    const item = $(element);
    const links = item.find("a[href]").filter((_i, el) => searchRoomId($(el)));
    const titles = links.filter(".title, .game-live-title");
    const anchor = titles.length ? titles.first() : links.filter((_i, el) => $(el).attr("title") || $(el).text().trim()).first();
    add(item, anchor, anchor.attr("title")?.trim() || anchor.text().trim());
  });
  $(".search-room-list li:has(.living)").each((_index, element) => {
    const item = $(element), nick = item.find(".nick").first().text().trim();
    if (nick && !list.some((card) => card.vod_remarks === nick)) add(item, item.find("a[href]").first(), nick);
  });
  return list;
}
function encodePlayId(value) {
  return Buffer.from(JSON.stringify(typeof value === "string" ? { url: value } : value), "utf8").toString("base64url");
}
function decodePlayId(id) {
  try {
    const value = JSON.parse(Buffer.from(String(id || ""), "base64url").toString("utf8"));
    const rid = roomId(value.rid), lineType = String(value.lineType || "").trim(), lineName = String(value.lineName || "").trim(), quality = String(value.quality || "").trim();
    if (rid && (lineType || lineName) && lineType.length <= 64 && lineName.length <= 160 && quality.length <= 128) {
      return { rid, lineType, lineName, ...quality ? { quality } : {} };
    }
    const url = mediaUrl(value.url);
    return !value.rid && url ? { url } : null;
  } catch {
    return null;
  }
}
function streamChoices(line) {
  const choices = new Map();
  for (const item of Array.isArray(line?.urls) ? line.urls : []) {
    const name = String(item?.displayName || "").trim(), url = mediaUrl(item?.url);
    if (url && name && name.length <= 128 && !choices.has(name)) choices.set(name, url);
  }
  return choices;
}
function selectLine(data, payload) {
  const lines = Array.isArray(data.data) ? data.data.filter(Boolean) : [];
  const line = payload.lineType && lines.find((item) => String(item.type || "").trim() === payload.lineType) || payload.lineName && lines.find((item) => String(item.name || "").trim() === payload.lineName);
  return streamChoices(line);
}
function selectStreamUrl(data, payload) {
  return selectLine(data, payload).get(payload.quality) || "";
}
function roomDetail(id, data) {
  const info = data.roomInfo, sources = [], lines = [];
  const priority = (line) => line?.type === "HS_flv" ? -1 : line?.type === "AL_flv" ? 1 : 0;
  for (const line of [...data.data].sort((a, b) => priority(a) - priority(b))) {
    if (!streamChoices(line).size) continue;
    const payload = { rid: id, lineType: String(line.type || "").trim(), lineName: String(line.name || "").trim() };
    if (!payload.lineType && !payload.lineName) continue;
    const label = cleanName(line.name).replace(/^播放地址_/, "").replace(/_flv$/i, " FLV");
    sources.push(label || "线路" + (sources.length + 1));
    lines.push("直播间$" + encodePlayId(payload));
  }
  if (lines.length) {
    sources.push("虎牙官网");
    lines.push("直播间$web_" + id);
  }
  return {
    vod_id: `huya_${id}`,
    vod_name: String(info.vod_name || ""),
    vod_pic: String(info.vod_pic || ""),
    vod_actor: String(info.vod_actor || ""),
    type_name: String(info.vod_remarks || ""),
    vod_remarks: lines.length ? "直播中" : "未开播或无公开线路",
    vod_content: `https://www.huya.com/${id}`,
    vod_play_from: sources.join("$$$"),
    vod_play_url: lines.join("$$$")
  };
}
async function* readTags(stream) {
  let pending = Buffer.alloc(0), header = true;
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    if (header) {
      if (pending.length < 13) continue;
      if (pending.toString("ascii", 0, 3) !== "FLV" || pending.readUInt32BE(5) !== 9) throw new Error("虎牙直播流格式无效");
      yield { type: 0, bytes: pending.subarray(0, 13) };
      pending = pending.subarray(13);
      header = false;
    }
    while (pending.length >= 11) {
      const size = pending.readUIntBE(1, 3) + 15;
      if (size > 8 * 1024 * 1024) throw new Error("虎牙直播帧过大");
      if (pending.length < size) break;
      const bytes = pending.subarray(0, size);
      pending = pending.subarray(size);
      if (bytes.readUInt32BE(size - 4) !== size - 4) throw new Error("虎牙直播帧不完整");
      yield { type: bytes[0], time: bytes.readUIntBE(4, 3) + bytes[7] * 16777216, bytes };
    }
  }
}
async function* relayFlv(open, signal) {
  const last = { 8: -1, 9: -1 };
  let started = false, origin, stalls = 0;
  while (!signal.aborted) {
    const before = last[9], start = Date.now();
    let first;
    let stream;
    try {
      stream = await open();
      for await (const { type, time, bytes } of readTags(stream)) {
        if (signal.aborted) return;
        if (!type) {
          if (!started) yield bytes;
          started = true;
          continue;
        }
        if (type !== 8 && type !== 9 && type !== 18) continue;
        const config = type === 18 || type === 9 && bytes[12] === 0 || type === 8 && bytes[11] >> 4 === 10 && bytes[12] === 0;
        if (config) {
          if (before >= 0) continue;
        } else {
          if (type === 9) first ??= time;
          if (time <= last[type]) continue;
          last[type] = time;
        }
        origin ??= time;
        const stamp = Math.max(0, time - origin);
        bytes.writeUIntBE(stamp & 16777215, 4, 3);
        bytes[7] = stamp >>> 24;
        yield bytes;
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!started || !["ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE", "ECONNABORTED", "ETIMEDOUT"].includes(error.code)) {
        throw Object.assign(new Error("虎牙直播流暂不可用"), { statusCode: 502 });
      }
    } finally {
      stream?.destroy?.();
    }
    if (signal.aborted) return;
    stalls = last[9] === before ? stalls + 1 : 0;
    if (stalls >= 5) return;
    const interval = Math.min(3e3, Math.max(900, (last[9] - (first ?? last[9])) / 2));
    const wait = Math.max(0, interval - (Date.now() - start));
    if (wait) await delay(wait, void 0, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
  }
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const configured = new URL(String(ctx.config?.apiBase || "http://dh.baicanuc.cn:3000").trim());
  if (!/^https?:$/.test(configured.protocol) || configured.username || configured.password || configured.search || configured.hash) throw new Error("虎牙解析接口地址无效");
  const apiBase = configured.href.replace(/\/+$/, "");
  const header = { "User-Agent": USER_AGENT, Referer: "https://www.huya.com/" };
  const filters = createFilters();
  const streams = new Map();
  function playbackUrl(request, url) {
    const parsed = new URL(url);
    if (!["https://tx.flv.huya.com", "https://hs.flv.huya.com"].includes(parsed.origin) || parsed.username || parsed.password || !parsed.pathname.endsWith(".flv")) return url;
    const id = randomUUID();
    streams.set(id, { url, expires: Date.now() + 30 * 60 * 1e3 });
    if (streams.size > 256) streams.delete(streams.keys().next().value);
    return resolvePublicServerBaseUrl(request) + "/stream/" + id + ".flv";
  }
  async function get(url, params, text = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await http.get(url, { params, headers: header, timeout: 9e3, maxContentLength: 3 * 1024 * 1024, responseType: text ? "text" : "json", ...text ? { transformResponse: [(value) => value] } : {} });
        return response.data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) throw Object.assign(new Error("虎牙上游接口暂不可用"), { statusCode: 502 });
      }
    }
  }
  return {
    meta: { key: "huya", name: "虎牙直播", type: 3 },
    api: async (fastify) => {
      fastify.get("/stream/:id.flv", async (request, reply) => {
        const stream = streams.get(request.params.id);
        if (!stream || stream.expires <= Date.now()) return reply.code(404).send();
        reply.type("video/x-flv").header("Cache-Control", "no-store").header("Accept-Ranges", "none");
        if (request.method === "HEAD") return reply.send();
        const controller = new AbortController();
        reply.raw.once("close", () => controller.abort());
        const open = async () => {
          let target = stream.url;
          for (let hop = 0; hop <= 2; hop++) {
            const response = await http.get(target, {
              headers: header,
              responseType: "stream",
              maxRedirects: 0,
              timeout: 12e3,
              signal: controller.signal,
              validateStatus: () => true
            });
            if (response.status === 200) return response.data;
            response.data.destroy();
            if (![301, 302, 307, 308].includes(response.status) || !response.headers.location) break;
            const next = new URL(response.headers.location, target);
            if (next.protocol !== "https:" || next.port || next.username || next.password || !next.pathname.endsWith(".flv") || !/\.(?:flv\.huya\.com|bytefcdnrd\.com)$/.test(next.hostname)) break;
            target = next.href;
          }
          throw new Error("虎牙直播流暂不可用");
        };
        return reply.send(Readable.from(relayFlv(open, controller.signal), { objectMode: false }));
      });
      fastify.post("/init", async () => ({}));
      fastify.post("/home", async () => ({ class: CLASSES, filters }));
      fastify.post("/category", async (request) => {
        const page = pageNumber(request.body?.page || request.body?.pg), category = String(request.body?.id || request.body?.tid || "1");
        const options = filters[category]?.[0];
        if (!options) return { page, pagecount: 1, limit: 120, total: 0, list: [] };
        const selected = String(request.body?.filters?.type || options.init);
        if (!options.value.some((item) => item.v === selected)) return { page, pagecount: 1, limit: 120, total: 0, list: [] };
        const data = await get("https://live.huya.com/liveHttpUI/getLiveList", { iGid: selected, iPageNo: page, iPageSize: 120 });
        const result = Array.isArray(data?.vList) ? data : data?.data;
        const rooms = Array.isArray(result?.vList) ? result.vList : [];
        const list = rooms.filter((item) => roomId(item?.lProfileRoom) && (item.sIntroduction || item.sNick) && !(Number(item.iIsSecret) > 0 || Number(item.iIsRoomPay) > 0)).map(liveCard);
        const limit = Number(result?.iPageSize) || 120;
        const total = Math.max(0, Number(result?.iTotal) || 0);
        const pagecount = Number(result?.iTotalPage) || Math.ceil(total / limit) || (rooms.length === limit ? page + 1 : page);
        return { page, pagecount, limit, total: total || list.length, list };
      });
      fastify.post("/detail", async (request) => {
        const id = roomId(Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id);
        if (!id) return { list: [] };
        let data;
        try {
          data = decryptRelayResponse(await get(`${apiBase}/getHuyaData`, { rid: id }, true));
        } catch {
          throw Object.assign(new Error("虎牙房间暂不可用或未开播"), { statusCode: 502 });
        }
        return { list: [roomDetail(id, data)] };
      });
      fastify.post("/search", async (request) => {
        const page = pageNumber(request.body?.page || request.body?.pg), keyword = String(request.body?.wd || "").trim();
        const list = keyword && page === 1 ? parseSearch(await get("https://www.huya.com/search", { hsk: keyword }, true)) : [];
        return { page, pagecount: 1, limit: 120, total: list.length, list };
      });
      fastify.post("/play", async (request) => {
        const webRoom = /^web_([0-9]{1,20})$/.exec(String(request.body?.id || ""));
        if (webRoom) return { parse: 1, url: "https://www.huya.com/" + webRoom[1], header, extra: { nodanmu: true } };
        const payload = decodePlayId(request.body?.id);
        let url = payload?.url || "";
        if (payload?.rid) {
          let data;
          try {
            data = decryptRelayResponse(await get(`${apiBase}/getHuyaData`, { rid: payload.rid }, true));
          } catch {
            throw Object.assign(new Error("虎牙直播地址暂不可用"), { statusCode: 502 });
          }
          const choices = selectLine(data, payload);
          for (const [name, source] of choices) choices.set(name, playbackUrl(request, source));
          if (!choices.size || payload.quality && !choices.has(payload.quality)) {
            throw Object.assign(new Error("虎牙所选线路或画质当前不可用"), { statusCode: 502 });
          }
          if (!payload.quality) {
            const entries = [...choices];
            if (payload.lineType === "HS_flv") entries.sort(([a], [b]) => Number(b === "超清") - Number(a === "超清"));
            const urls = entries.map(([name, url2], index) => ({ name, url: url2, headers: header, priority: choices.size - index }));
            const formats = new Set(urls.map((item) => new URL(item.url).pathname.split(".").pop().toLowerCase()));
            const format = formats.size === 1 ? [...formats][0] : "";
            return {
              parse: 0,
              url: urls.flatMap((item) => [item.name, item.url]),
              data: urls[0].url,
              urls,
              header,
              ...format ? { format: format === "m3u8" ? "hls" : format } : {},
              extra: { nodanmu: true }
            };
          }
          url = choices.get(payload.quality);
        }
        const ext = url ? new URL(url).pathname.split(".").pop().toLowerCase() : "";
        return { parse: 0, url, header, ...ext ? { format: ext === "m3u8" ? "hls" : ext } : {}, extra: { nodanmu: true } };
      });
    }
  };
}
var huya_default = createSpider;
export {
  configSchema,
  createFilters,
  createSpider,
  decodePlayId,
  decryptRelayResponse,
  huya_default as default,
  encodePlayId,
  liveCard,
  parseSearch,
  relayFlv,
  roomDetail,
  selectStreamUrl
};
