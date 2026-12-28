import axios from "axios";
import { createDecipheriv } from "node:crypto";
var USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36";
var PROTOCOL_KEY = Buffer.from("0123456789abcdef", "utf8");
var CLASSES = [
  { type_id: "4", type_name: "网游竞技" },
  { type_id: "5", type_name: "单机游戏" },
  { type_id: "6", type_name: "手游游戏" },
  { type_id: "20", type_name: "娱乐" }
];
var configSchema = {
  apiBase: { label: "直播解析接口", type: "text", default: "http://dh.baicanuc.cn:3000", description: "参考源使用的公共解析服务；支持填写同协议接口地址。" }
};
var cleanName = (value) => String(value || "").replace(/[$#]/g, " ").trim();
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var roomId = (value) => {
  const id = String(value || "").replace(/^douyu_/, "");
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
  if (typeof text !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error("斗鱼解析数据格式无效");
  const decipher = createDecipheriv("aes-128-ecb", PROTOCOL_KEY, null);
  const data = JSON.parse(Buffer.concat([decipher.update(Buffer.from(text, "base64")), decipher.final()]).toString("utf8"));
  if (!data || typeof data !== "object") throw new Error("斗鱼解析数据无效");
  return data;
}
function encodePlayId(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}
function decodePlayId(id) {
  try {
    const value = JSON.parse(Buffer.from(String(id || ""), "base64url").toString("utf8"));
    const rid = roomId(value.rid), rate = String(value.rate ?? "0"), cdn = String(value.cdn || "");
    return rid && /^-?\d{1,6}$/.test(rate) && /^[a-zA-Z0-9_-]{1,64}$/.test(cdn) ? { rid, rate, cdn } : null;
  } catch {
    return null;
  }
}
function categoryFilters(items) {
  const seen = new Set(), values = [];
  for (const item of Array.isArray(items) ? items : []) {
    const name = String(item?.cname2 || ""), id = String(item?.cid2 || "");
    if (!name || !/^\d+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    values.push({ n: name, v: id });
  }
  return values.length ? [{ key: "type", name: "", init: values[0].v, value: values }] : [];
}
function roomCards(items) {
  const list = [];
  for (const item of Array.isArray(items) ? items : []) {
    const id = roomId(item?.rid), name = String(item?.rn || item?.roomName || "").trim();
    if (!id || !name) continue;
    list.push({
      vod_id: "douyu_" + id,
      vod_name: name,
      vod_pic: String(item.rs16 || item.roomSrc || item.rs1 || ""),
      vod_remarks: String(item.nn || item.nickName || item.nickname || "直播"),
      style: { type: "rect", ratio: 1.78 }
    });
  }
  return list;
}
function roomDetail(id, data) {
  const info = data.roomInfo || {}, sources = [], lines = [];
  const rates = Array.isArray(data.multirates) && data.multirates.length ? data.multirates : [{ name: "原画", rate: 0 }];
  for (const line of Number(info.isTicket) > 0 || Number(info.isLive) === 0 ? [] : Array.isArray(data.cdnsWithName) ? data.cdnsWithName : []) {
    const cdn = String(line?.cdn || "");
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(cdn)) continue;
    const episodes = rates.map((quality, index) => {
      if (!quality) return "";
      const payload = { rid: id, rate: String(quality.rate ?? 0), cdn };
      return /^-?\d{1,6}$/.test(payload.rate) ? `${cleanName(quality.name) || `画质${index + 1}`}$${encodePlayId(payload)}` : "";
    }).filter(Boolean);
    if (!episodes.length) continue;
    sources.push(cleanName(line.name) || `线路${sources.length + 1}`);
    lines.push(episodes.join("#"));
  }
  return {
    vod_id: `douyu_${id}`,
    vod_name: String(info.roomName || ""),
    vod_pic: String(info.roomSrc || ""),
    vod_actor: String(info.nickname || ""),
    type_name: String(info.cate2Name || ""),
    vod_area: String(info.hn || ""),
    vod_remarks: Number(info.isTicket) > 0 ? "需要付费或登录" : Number(info.isLive) === 1 && lines.length ? "直播中" : "未开播或无公开线路",
    vod_content: String(info.notice || `https://www.douyu.com/${id}`),
    vod_play_from: sources.join("$$$"),
    vod_play_url: lines.join("$$$")
  };
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const configured = new URL(String(ctx.config?.apiBase || "http://dh.baicanuc.cn:3000").trim());
  if (!/^https?:$/.test(configured.protocol) || configured.username || configured.password || configured.search || configured.hash) throw new Error("斗鱼解析接口地址无效");
  const apiBase = configured.href.replace(/\/+$/, "");
  const header = { "User-Agent": USER_AGENT, Referer: "https://www.douyu.com/" };
  let filters, filtersAt = 0, pending;
  async function get(url, params, text = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return (await http.get(url, { params, headers: header, timeout: 9e3, maxContentLength: 3 * 1024 * 1024, responseType: text ? "text" : "json", ...text ? { transformResponse: [(value) => value] } : {} })).data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) throw Object.assign(new Error("斗鱼上游接口暂不可用"), { statusCode: 502 });
      }
    }
  }
  async function getFilters() {
    if (filters && Date.now() - filtersAt < 30 * 60 * 1e3) return filters;
    if (!pending) pending = Promise.all(CLASSES.map(async (category) => {
      const data = await get("https://www.douyu.com/japi/weblist/apinc/getC2List", { customClassId: category.type_id, offset: 0, limit: 200 });
      return [category.type_id, categoryFilters(data?.data?.list)];
    })).then((entries) => {
      filters = Object.fromEntries(entries);
      filtersAt = Date.now();
      return filters;
    }).finally(() => {
      pending = void 0;
    });
    return pending;
  }
  return {
    meta: { key: "douyu", name: "斗鱼直播", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        filters = void 0;
        filtersAt = 0;
        return {};
      });
      fastify.post("/home", async () => ({ class: CLASSES, filters: await getFilters() }));
      fastify.post("/category", async (request) => {
        const page = pageNumber(request.body?.page || request.body?.pg), category = String(request.body?.id || request.body?.tid || "4");
        const options = (await getFilters())[category]?.[0];
        if (!options) return { page, pagecount: 1, limit: 120, total: 0, list: [] };
        const selected = String(request.body?.filters?.type || options.init);
        if (!options.value.some((item) => item.v === selected)) return { page, pagecount: 1, limit: 120, total: 0, list: [] };
        const data = await get(`https://www.douyu.com/gapi/rkc/directory/mixList/2_${selected}/${page}`);
        const list = roomCards(data?.data?.rl);
        const pagecount = Math.max(1, Number(data?.data?.pgcnt) || (list.length === 120 ? page + 1 : page));
        return { page, pagecount, limit: 120, total: Math.max(0, Number(data?.data?.total) || 0), list };
      });
      fastify.post("/detail", async (request) => {
        const id = roomId(Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id);
        if (!id) return { list: [] };
        let data;
        try {
          data = decryptRelayResponse(await get(`${apiBase}/getDouyuData`, { rid: id }, true));
        } catch {
          throw Object.assign(new Error("斗鱼房间暂不可用或未开播"), { statusCode: 502 });
        }
        return { list: [roomDetail(id, data)] };
      });
      fastify.post("/search", async (request) => {
        const page = pageNumber(request.body?.page || request.body?.pg), keyword = String(request.body?.wd || "").trim();
        const data = keyword ? await get("https://www.douyu.com/japi/search/api/searchShow", { page, pageSize: 28, kw: keyword }) : {};
        const list = roomCards(data?.data?.relateShow);
        const limit = pageNumber(data?.data?.pageSize || 28);
        const total = Math.max(0, Number(data?.data?.total) || 0);
        const pagecount = Number(data?.data?.pageCount) || Math.ceil(total / limit) || (list.length === limit ? page + 1 : page);
        return { page, pagecount: Math.max(page, pagecount), limit, total: total || list.length, list };
      });
      fastify.post("/play", async (request) => {
        const payload = decodePlayId(request.body?.id);
        if (!payload) return { parse: 0, url: "", header, extra: { nodanmu: true } };
        let data;
        try {
          data = decryptRelayResponse(await get(`${apiBase}/getDouyuData`, payload, true));
        } catch {
          throw Object.assign(new Error("斗鱼直播地址暂不可用"), { statusCode: 502 });
        }
        if (Number(data.roomInfo?.isTicket) > 0) throw Object.assign(new Error("该斗鱼房间需要付费或登录"), { statusCode: 403 });
        if (Number(data.roomInfo?.isLive) === 0) throw Object.assign(new Error("该斗鱼房间已下播"), { statusCode: 410 });
        const url = mediaUrl(data.url);
        if (!url) throw Object.assign(new Error("斗鱼未返回公开媒体地址"), { statusCode: 502 });
        const ext = new URL(url).pathname.split(".").pop().toLowerCase();
        return { parse: 0, url, header, format: ext === "m3u8" ? "hls" : ext, extra: { nodanmu: true } };
      });
    }
  };
}
var douyu_default = createSpider;
export {
  categoryFilters,
  configSchema,
  createSpider,
  decodePlayId,
  decryptRelayResponse,
  douyu_default as default,
  encodePlayId,
  roomDetail
};
