import axios from "axios";
var HOST = "https://live.kuaishou.com";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
var HEADER = { "User-Agent": USER_AGENT, Referer: HOST + "/", Origin: HOST, Accept: "application/json, text/plain, */*" };
var CLASSES = [{ type_id: "hot", type_name: "热门直播" }];
var PAGE_SIZE = 50;
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var text = (value) => String(value || "").replace(/<[^>]*>/g, "").trim();
function roomReference(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rid = String(value.rid || ""), authorId = String(value.authorId || "");
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(rid) || !/^[a-zA-Z0-9_-]{1,128}$/.test(authorId)) return null;
  if (value.page === void 0) return { rid, authorId };
  const page = Number(value.page);
  return Number.isInteger(page) && page >= 1 && page <= 200 ? { rid, authorId, page } : null;
}
function encodeRoomId(value) {
  const reference = roomReference(value);
  return reference ? "kuaishou_" + Buffer.from(JSON.stringify(reference), "utf8").toString("base64url") : "";
}
function decodeRoomId(value) {
  const id = String(value || "").trim();
  if (/^[1-9]\d{0,19}$/.test(id)) return { rid: id, authorId: id };
  if (!id.startsWith("kuaishou_") || id.length > 512) return null;
  try {
    return roomReference(JSON.parse(Buffer.from(id.slice(9), "base64url").toString("utf8")));
  } catch {
    return null;
  }
}
function mediaUrl(value) {
  try {
    const raw = String(value || "").trim(), url = new URL(raw.startsWith("//") ? "https:" + raw : raw);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && /\.(?:flv|m3u8|mp4)$/i.test(url.pathname) ? url.href : "";
  } catch {
    return "";
  }
}
function selectStream(room) {
  const choices = [], seen = new Set();
  function add(item, codec) {
    const url = mediaUrl(item?.url);
    if (!url || seen.has(url)) return;
    seen.add(url);
    const ext = new URL(url).pathname.split(".").pop().toLowerCase();
    choices.push({
      url,
      format: ext === "m3u8" ? "hls" : ext,
      codec: String(item.codec || codec || "h264").toLowerCase(),
      quality: String(item.qualityType || item.quality || "").toUpperCase(),
      level: Number(item.level) || 0,
      bitrate: Number(item.bitrate) || 0,
      hidden: item.hidden === true || Number(item.hidden) === 1
    });
  }
  function collect(value, codec = "h264", depth = 0) {
    if (!value || depth > 4) return;
    if (Array.isArray(value)) {
      for (const item of value) collect(item, codec, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    const type = String(value.type || codec).toLowerCase();
    if (Array.isArray(value.representation)) for (const item of value.representation) add(item, type);
    if (value.adaptationSet) collect(value.adaptationSet, type, depth + 1);
    for (const key of ["h264", "H264", "hevc", "HEVC", "h265", "H265"]) {
      if (value[key]) collect(value[key], key, depth + 1);
    }
  }
  collect(room?.playUrls || room?.playUrl);
  for (const [quality, value] of Object.entries(room?.multiResolutionHlsPlayUrls || {})) {
    for (const item of Array.isArray(value?.urls) ? value.urls : []) add({ ...item, qualityType: quality, level: Number.parseInt(quality, 10) }, "h264");
  }
  if (!choices.length) add({ url: room?.url }, "h264");
  const rank = (quality) => {
    const index = ["BLUE_RAY", "BLUERAY", "SUPER", "HIGH", "STANDARD"].indexOf(quality);
    return index < 0 ? 10 : index;
  };
  const hevc = (item) => /hevc|h265|h.265/.test(item.codec);
  choices.sort((a, b) => Number(hevc(a)) - Number(hevc(b)) || Number(a.hidden) - Number(b.hidden) || rank(a.quality) - rank(b.quality) || b.level - a.level || b.bitrate - a.bitrate || Number(a.format !== "hls") - Number(b.format !== "hls"));
  return choices[0] || null;
}
function normalizeRoom(item, reference) {
  if (!item || typeof item !== "object") return null;
  const author = item.author || {}, rid = String(item.id || item.liveStreamId || item.streamId || reference?.rid || "");
  const authorId = String(author.id || author.userId || reference?.authorId || "");
  const ref = roomReference({ rid, authorId, ...reference?.page ? { page: reference.page } : {} });
  if (!ref) return null;
  const pic = String(item.poster || item.coverUrl || item.gameInfo?.poster || author.avatar || author.headerUrl || "");
  return {
    reference: ref,
    title: text(item.caption || item.title) || text(author.name || author.user_name) || "快手直播",
    nickname: text(author.name || author.user_name),
    picture: pic.startsWith("//") ? "https:" + pic : pic,
    category: text(item.gameInfo?.name || item.gameInfo?.gameName),
    watching: item.watchingCount ?? item.watching_count,
    // 热门接口的 living 可能为 false，不能用它否定同一接口公开提供的媒体流。
    living: true,
    playUrls: item.playUrls || item.playUrl,
    multiResolutionHlsPlayUrls: item.multiResolutionHlsPlayUrls,
    url: item.url
  };
}
function roomCard(room) {
  return {
    vod_id: encodeRoomId(room.reference),
    vod_name: room.title,
    vod_pic: room.picture,
    vod_remarks: [room.nickname, room.category, room.watching].filter((value) => value !== void 0 && value !== "").join(" · ") || "直播",
    style: { type: "rect", ratio: 1.78 }
  };
}
function roomDetail(room) {
  const available = room.living && Boolean(selectStream(room)), card = roomCard(room);
  return {
    ...card,
    vod_actor: room.nickname,
    type_name: room.category,
    vod_content: room.title,
    vod_remarks: room.living ? available ? "直播中" : "暂无公开线路" : "未开播",
    vod_play_from: available ? "快手直播" : "",
    vod_play_url: available ? "直播间$" + card.vod_id : ""
  };
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios, rooms = new Map(), pages = new Map(), pending = new Map();
  async function get(path, params) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await http.get(HOST + path, { params, headers: HEADER, timeout: 9e3, maxContentLength: 3 * 1024 * 1024 });
        const data = response.data?.data;
        if (!data || typeof data !== "object" || data.result !== void 0 && Number(data.result) !== 1) {
          throw Object.assign(new Error("快手未返回公开直播数据"), { statusCode: 502 });
        }
        return data;
      } catch (error) {
        if (error.statusCode || attempt === 1 || error.response?.status && error.response.status < 500) {
          throw Object.assign(new Error("快手公开接口暂不可用"), { statusCode: error.response?.status === 403 ? 403 : error.statusCode || 502 });
        }
      }
    }
  }
  function remember(room) {
    const key = encodeRoomId(room.reference);
    rooms.delete(key);
    rooms.set(key, { room, at: Date.now() });
    if (rooms.size > 300) rooms.delete(rooms.keys().next().value);
  }
  async function hotPage(page, refresh = false) {
    const cached = pages.get(page);
    if (!refresh && cached && Date.now() - cached.at < 30 * 1e3) return cached.data;
    const key = "page:" + page;
    if (!pending.has(key)) pending.set(key, get("/live_api/hot/list", { page }).then((data) => {
      if (!Array.isArray(data.list)) throw Object.assign(new Error("快手热门直播数据无效"), { statusCode: 502 });
      const list = [], seen = new Set();
      for (const item of data.list) {
        const room = normalizeRoom(item, { page });
        if (!room || !room.living) continue;
        const id = encodeRoomId(room.reference);
        if (seen.has(id)) continue;
        seen.add(id);
        remember(room);
        list.push(room);
      }
      const hasMore = data.hasMore === void 0 ? Boolean(data.cursor) : data.hasMore === true || Number(data.hasMore) === 1;
      const result = { list, hasMore, total: Math.max(0, Number(data.total) || 0) };
      pages.set(page, { data: result, at: Date.now() });
      if (pages.size > 8) pages.delete(pages.keys().next().value);
      return result;
    }).finally(() => {
      pending.delete(key);
    }));
    return pending.get(key);
  }
  async function liveRoom(reference, refresh = false) {
    const key = encodeRoomId(reference), cached = rooms.get(key);
    if (!refresh && cached && Date.now() - cached.at < 30 * 1e3) return cached.room;
    if (!pending.has(key)) pending.set(key, (async () => {
      if (reference.page) {
        const data2 = await hotPage(reference.page, refresh);
        const listed = data2.list.find((room2) => room2.reference.rid === reference.rid && room2.reference.authorId === reference.authorId);
        if (listed) return listed;
      }
      const data = await get("/live_api/liveroom/livedetail", { principalId: reference.authorId });
      if (!data.liveStream || typeof data.liveStream !== "object") throw Object.assign(new Error("该快手房间已下播或无公开直播"), { statusCode: 410 });
      const item = {
        ...data.liveStream,
        id: data.liveStream.id || data.liveStream.liveStreamId || reference.rid,
        author: { ...cached?.room ? { name: cached.room.nickname, avatar: cached.room.picture } : {}, ...data.author, id: reference.authorId },
        caption: data.liveStream.caption || data.liveStream.title || cached?.room.title,
        poster: data.liveStream.poster || data.liveStream.coverUrl || cached?.room.picture,
        gameInfo: data.gameInfo || (cached?.room.category ? { name: cached.room.category } : {})
      };
      const room = normalizeRoom(item, reference);
      remember(room);
      return room;
    })().finally(() => {
      pending.delete(key);
    }));
    return pending.get(key);
  }
  function pageResult(list, page, hasMore, total = 0) {
    return { page, pagecount: hasMore ? page + 1 : page, limit: PAGE_SIZE, total, list };
  }
  return {
    meta: { key: "kuaishou", name: "快手直播", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        rooms.clear();
        pages.clear();
        return {};
      });
      fastify.post("/home", async () => ({ class: CLASSES, filters: {}, list: (await hotPage(1)).list.map(roomCard) }));
      fastify.post("/category", async (request) => {
        const body = request.body || {}, page = pageNumber(body.page || body.pg), id = String(body.id || body.tid || "hot");
        if (id !== "hot") return pageResult([], page, false);
        const data = await hotPage(page);
        return pageResult(data.list.map(roomCard), page, data.hasMore, data.total);
      });
      fastify.post("/detail", async (request) => {
        const input = request.body?.id, ids = Array.isArray(input) ? input.slice(0, 4) : [input], list = [];
        for (const id of ids) {
          const reference = decodeRoomId(id);
          if (reference) list.push(roomDetail(await liveRoom(reference)));
        }
        return { list };
      });
      fastify.post("/search", async (request) => {
        const body = request.body || {}, page = pageNumber(body.page || body.pg), keyword = text(body.wd);
        if (!keyword) return pageResult([], page, false);
        const direct = decodeRoomId(keyword);
        if (direct) {
          if (page > 1) return pageResult([], page, false);
          const room = await liveRoom(direct);
          return pageResult(room.living ? [roomCard(room)] : [], page, false);
        }
        const data = await hotPage(page), term = keyword.toLowerCase();
        const list = data.list.filter((room) => [room.title, room.nickname, room.category, room.reference.rid, room.reference.authorId].some((value) => String(value).toLowerCase().includes(term))).map(roomCard);
        return pageResult(list, page, data.hasMore);
      });
      fastify.post("/play", async (request) => {
        const reference = decodeRoomId(request.body?.id);
        if (!reference) return { parse: 0, url: "", header: HEADER, extra: { nodanmu: true } };
        const room = await liveRoom(reference, true);
        if (!room.living) throw Object.assign(new Error("该快手房间已下播"), { statusCode: 410 });
        const selected = selectStream(room);
        if (!selected) throw Object.assign(new Error("快手未返回公开媒体地址"), { statusCode: 502 });
        return { parse: 0, url: selected.url, format: selected.format, header: HEADER, extra: { nodanmu: true } };
      });
    }
  };
}
var kuaishou_default = createSpider;
export {
  createSpider,
  decodeRoomId,
  kuaishou_default as default,
  encodeRoomId,
  normalizeRoom,
  roomCard,
  roomDetail,
  selectStream
};
