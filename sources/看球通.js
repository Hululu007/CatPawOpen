import axios from "axios";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
var LIMIT = 30;
var CLASSES = [
  { type_id: "-1", type_name: "全部" },
  { type_id: "1", type_name: "足球" },
  { type_id: "2", type_name: "篮球" },
  { type_id: "4", type_name: "原声" },
  { type_id: "11", type_name: "电竞" }
];
var configSchema = {
  baseUrl: { label: "API 地址", type: "text", default: "https://aapi20.xbncs.com/api" }
};
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var roomId = (value) => /^\d{1,20}$/.test(String(value || "")) ? String(value) : "";
var mediaUrl = (value) => {
  try {
    const url = new URL(String(value || ""));
    return /^https?:$/.test(url.protocol) && /\.(?:m3u8|flv|mp4)$/i.test(url.pathname) ? url.href : "";
  } catch {
    return "";
  }
};
function encodePlayId(url) {
  return Buffer.from(JSON.stringify({ url }), "utf8").toString("base64url");
}
function decodePlayId(id) {
  try {
    return mediaUrl(JSON.parse(Buffer.from(String(id || ""), "base64url").toString("utf8")).url);
  } catch {
    return "";
  }
}
function roomCard(item) {
  const remarks = [item.navName, item.leagueName, item.nickName].filter(Boolean);
  return {
    vod_id: String(item.roomId ?? item.id ?? ""),
    vod_name: String(item.title || ""),
    vod_pic: String(item.cover || item.coverNew || ""),
    vod_remarks: remarks.join(" · ") || "直播",
    style: { type: "rect", ratio: 1.78 }
  };
}
function roomDetail(id, info) {
  const seen = new Set(), labels = [], lines = [];
  for (const value of [info.pullUrl, info.pushUrl]) {
    const url = mediaUrl(value);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const label = /\.m3u8(?:[?#]|$)/i.test(url) ? "HLS直播" : /\.flv(?:[?#]|$)/i.test(url) ? "FLV直播" : "录像";
    labels.push(labels.includes(label) ? label + " 2" : label);
    lines.push((label === "录像" ? "录像" : "直播间") + "$" + encodePlayId(url));
  }
  return {
    ...roomCard({ ...info, roomId: id }),
    vod_actor: String(info.nickName || ""),
    vod_content: String(info.notice || ""),
    vod_play_from: labels.join("$$$"),
    vod_play_url: lines.join("$$$")
  };
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const configured = new URL(String(ctx.config?.baseUrl || "https://aapi20.xbncs.com/api").trim());
  if (!/^https?:$/.test(configured.protocol) || configured.username || configured.password || configured.search || configured.hash) throw new Error("看球通 API 地址无效");
  const baseUrl = configured.href.replace(/\/+$/, "");
  const header = { "User-Agent": USER_AGENT };
  async function get(path, params) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await http.get(`${baseUrl}${path}`, { params: { ...params, channelId: 3, platform: 1 }, headers: header, timeout: 9e3, maxContentLength: 2 * 1024 * 1024 });
        const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
        if (!data || typeof data !== "object" || !data.data || typeof data.data !== "object") throw new Error("invalid data");
        return data.data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) throw Object.assign(new Error("看球通接口暂不可用"), { statusCode: 502 });
      }
    }
  }
  async function listRooms(page, category, keyword = "") {
    const data = await get("/room/page", { roomType: "", navId: category === "-1" ? "" : category, roomId: "", word: keyword, page, pageSize: LIMIT });
    if (!Array.isArray(data.list)) throw Object.assign(new Error("看球通房间列表暂不可用"), { statusCode: 502 });
    const list = data.list.filter((item) => roomId(item?.roomId) && item.title).map(roomCard);
    const total = Math.max(0, Number(data.total) || list.length);
    return { page, pagecount: Math.max(1, Number(data.pages) || Math.ceil(total / LIMIT)), limit: LIMIT, total, list };
  }
  return {
    meta: { key: "kanqiutong", name: "看球通", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => ({}));
      fastify.post("/home", async () => ({ class: CLASSES, filters: {} }));
      fastify.post("/category", async (request) => {
        const page = pageNumber(request.body?.page), category = String(request.body?.id ?? "-1");
        return CLASSES.some((item) => item.type_id === category) ? listRooms(page, category) : { page, pagecount: 1, total: 0, limit: LIMIT, list: [] };
      });
      fastify.post("/detail", async (request) => {
        const id = roomId(Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id);
        if (!id) return { list: [] };
        const info = await get("/room/info", { roomId: id });
        return { list: info.id || info.roomId || info.title ? [roomDetail(id, info)] : [] };
      });
      fastify.post("/search", async (request) => {
        const page = pageNumber(request.body?.page), keyword = String(request.body?.wd || "").trim();
        return keyword ? listRooms(page, "-1", keyword) : { page, pagecount: 1, total: 0, limit: LIMIT, list: [] };
      });
      fastify.post("/play", async (request) => {
        const url = decodePlayId(request.body?.id);
        return { parse: 0, url, header, ...url ? { format: /\.m3u8(?:[?#]|$)/i.test(url) ? "hls" : /\.flv(?:[?#]|$)/i.test(url) ? "flv" : "mp4" } : {}, extra: { nodanmu: true } };
      });
    }
  };
}
var kanqiutong_default = createSpider;
export {
  configSchema,
  createSpider,
  decodePlayId,
  kanqiutong_default as default,
  encodePlayId,
  roomCard,
  roomDetail
};
