import axios from "axios";
var HOST = "https://live.douyin.com";
var API_HOST = "https://webcast.amemv.com";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
var CLASSES = [
  { type_id: "1010045$1", type_name: "王者" },
  { type_id: "101$4", type_name: "聊天" },
  { type_id: "102$4", type_name: "音乐" },
  { type_id: "103$4", type_name: "游戏" },
  { type_id: "104$4", type_name: "二次元" },
  { type_id: "105$4", type_name: "舞蹈" },
  { type_id: "106$4", type_name: "文化" },
  { type_id: "107$4", type_name: "生活" },
  { type_id: "108$4", type_name: "运动" }
];
var PLAY_HEADER = { "User-Agent": USER_AGENT, Referer: HOST + "/", Accept: "*/*" };
var PAGE_SIZE = 15;
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var first = (...values) => values.find((value) => value !== void 0 && value !== null && value !== "");
function roomReference(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const webRid = String(value.webRid || ""), roomId = String(value.roomId || "");
  if (webRid && !/^[a-zA-Z0-9_-]{1,128}$/.test(webRid)) return null;
  if (roomId && !/^[1-9]\d{0,31}$/.test(roomId)) return null;
  return webRid || roomId ? { webRid, roomId } : null;
}
function encodeRoomId(value) {
  const reference = roomReference(value);
  return reference ? "douyin_" + Buffer.from(JSON.stringify(reference), "utf8").toString("base64url") : "";
}
function decodeRoomId(value) {
  const id = String(value || "").trim();
  if (/^[1-9]\d{0,31}$/.test(id)) return { webRid: id, roomId: "" };
  if (!id.startsWith("douyin_") || id.length > 512) return null;
  try {
    return roomReference(JSON.parse(Buffer.from(id.slice(7), "base64url").toString("utf8")));
  } catch {
    return null;
  }
}
function mediaUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && (/\.(?:m3u8|flv|mp4)$/i.test(url.pathname) || /\/(?:live|stream|thirdgame)\//i.test(url.pathname)) ? url.href : "";
  } catch {
    return "";
  }
}
function selectStream(room) {
  const stream = room?.stream_url || {}, choices = [], seen = new Set();
  function add(format, quality, value) {
    const url = mediaUrl(typeof value === "string" ? value : first(value?.url, value?.main, value?.origin, value?.[format]));
    if (!url || seen.has(url)) return;
    seen.add(url);
    choices.push({ url, format, quality: String(quality || "").toUpperCase() });
  }
  for (const [quality, value] of Object.entries(stream.hls_pull_url_map || {})) add("hls", quality, value);
  for (const [quality, value] of Object.entries(stream.flv_pull_url || {})) add("flv", quality, value);
  if (!choices.some((item) => item.format === "hls")) add("hls", "ORIGION", stream.hls_pull_url);
  let data = stream.live_core_sdk_data?.pull_data?.stream_data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      data = null;
    }
  }
  for (const [quality, value] of Object.entries(data?.data || {})) {
    for (const format of ["hls", "flv"]) add(format, quality, value?.main?.[format]);
  }
  const qualityRank = (value) => {
    const index = ["ORIGION", "ORIGIN", "ORIGINAL", "FULL_HD1", "HD1", "SD2", "SD1"].indexOf(value);
    return index < 0 ? 20 : index;
  };
  choices.sort((a, b) => Number(a.format !== "hls") - Number(b.format !== "hls") || qualityRank(a.quality) - qualityRank(b.quality));
  return choices[0] || null;
}
var isOffline = (room) => Number(room?.status) > 0 && Number(room.status) !== 2;
var picture = (room) => first(room?.cover?.url_list?.[0], room?.owner?.avatar_large?.url_list?.[0], "") || "";
function publicRoom(room) {
  return {
    id_str: String(room.id_str || room.id || ""),
    status: room.status,
    title: String(room.title || ""),
    owner: { nickname: String(room.owner?.nickname || ""), web_rid: String(room.owner?.web_rid || "") },
    cover: { url_list: [picture(room)] },
    user_count: room.stats?.user_count_str || room.user_count_str || room.user_count,
    stream_url: room.stream_url
  };
}
function roomCard(reference, room) {
  const id = encodeRoomId(reference);
  if (!id || !room || typeof room !== "object") return null;
  return {
    vod_id: id,
    vod_name: String(room.title || room.owner?.nickname || "抖音直播"),
    vod_pic: picture(room),
    vod_remarks: [room.owner?.nickname, room.user_count].filter((value) => value !== void 0 && value !== "").join(" · ") || "直播",
    style: { type: "rect", ratio: 1.78 }
  };
}
function roomDetail(reference, room) {
  const card = roomCard(reference, room), available = !isOffline(room) && Boolean(selectStream(room));
  return {
    ...card,
    vod_actor: String(room.owner?.nickname || ""),
    vod_content: String(room.title || ""),
    vod_remarks: isOffline(room) ? "未开播" : available ? "直播中" : "暂无公开线路",
    // 画质是同一直播间的播放选项，保持详情只有一个直播条目。
    vod_play_from: available ? "抖音直播" : "",
    vod_play_url: available ? "直播间$" + card.vod_id : ""
  };
}
function searchRoom(item) {
  for (let value of [
    item?.lives?.rawdata,
    item?.lives?.raw_data,
    item?.live?.rawdata,
    item?.live_info?.rawdata,
    item?.aweme_info?.live_info?.rawdata,
    item?.rawdata,
    item?.lives,
    item?.live,
    item?.live_info,
    item?.room,
    item
  ]) {
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (!value || typeof value !== "object") continue;
    const room = value.room || value, roomId = first(room.id_str, room.room_id_str, room.room_id, room.id);
    if (/^[1-9]\d{0,31}$/.test(String(roomId || ""))) {
      return { reference: roomReference({ webRid: first(room.owner?.web_rid, room.web_rid, ""), roomId }), room: publicRoom(room) };
    }
  }
  return null;
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios, rooms = new Map(), pending = new Map();
  let guestCookie = "", guestAt = 0, guestPending;
  async function request(url, params, headers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return (await http.get(url, { params, headers, timeout: 9e3, maxContentLength: 3 * 1024 * 1024 })).data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) {
          throw Object.assign(new Error("抖音公开接口暂不可用"), { statusCode: error.response?.status === 403 ? 403 : 502 });
        }
      }
    }
  }
  async function guestHeaders() {
    if (Date.now() - guestAt >= (guestCookie ? 25 * 60 * 1e3 : 60 * 1e3)) {
      if (!guestPending) guestPending = (async () => {
        guestCookie = "";
        try {
          const response = await http.get(HOST + "/", { headers: PLAY_HEADER, timeout: 8e3, maxContentLength: 3 * 1024 * 1024 });
          const cookies = response.headers?.["set-cookie"] || [];
          const cookie = (Array.isArray(cookies) ? cookies : [cookies]).find((value) => typeof value === "string" && /^ttwid=/i.test(value));
          guestCookie = cookie?.split(";")[0] || "";
        } catch {
        }
        guestAt = Date.now();
      })().finally(() => {
        guestPending = void 0;
      });
      await guestPending;
    }
    return {
      "User-Agent": USER_AGENT,
      Referer: HOST + "/",
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      ...guestCookie ? { Cookie: guestCookie } : {}
    };
  }
  function remember(reference, room) {
    const key = encodeRoomId(reference);
    if (!key) return;
    rooms.delete(key);
    rooms.set(key, { room: publicRoom(room), at: Date.now() });
    if (rooms.size > 200) rooms.delete(rooms.keys().next().value);
  }
  async function getRoom(reference, refresh = false) {
    const key = encodeRoomId(reference), cached = rooms.get(key);
    if (!refresh && cached && Date.now() - cached.at < 30 * 1e3) return cached.room;
    if (!pending.has(key)) pending.set(key, (async () => {
      const params = {
        aid: 6383,
        app_name: "douyin_web",
        live_id: 1,
        device_platform: "web",
        enter_from: "web_live",
        browser_language: "zh-CN",
        browser_platform: "Win32",
        browser_name: "Chrome",
        browser_version: "120.0.0.0",
        is_need_double_stream: false,
        ...reference.webRid ? { web_rid: reference.webRid } : {},
        ...reference.roomId ? { room_id_str: reference.roomId } : {}
      };
      const headers = await guestHeaders();
      for (const host of [HOST, API_HOST]) {
        const data = await request(host + "/webcast/room/web/enter/", params, headers);
        if (typeof data === "string" && !data.trim()) continue;
        const item = data?.data?.data?.[0], room = item?.room || item;
        if (Number(data?.status_code) !== 0 || !room || typeof room !== "object") break;
        remember(reference, room);
        return publicRoom(room);
      }
      throw Object.assign(new Error("抖音房间暂不可用或未开播"), { statusCode: 502 });
    })().finally(() => {
      pending.delete(key);
    }));
    return pending.get(key);
  }
  function pageResult(list, page, limit, hasMore, total) {
    return {
      page,
      pagecount: (hasMore === void 0 ? list.length >= limit : hasMore === true || Number(hasMore) === 1) ? page + 1 : page,
      limit,
      total: Math.max(0, Number(total) || 0),
      list
    };
  }
  return {
    meta: { key: "douyinlive", name: "抖音直播", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        rooms.clear();
        guestAt = 0;
        await guestHeaders();
        return {};
      });
      fastify.post("/home", async () => ({ class: CLASSES, filters: {} }));
      fastify.post("/category", async (requestBody) => {
        const body = requestBody.body || {}, page = pageNumber(body.page || body.pg), id = String(body.id || body.tid || CLASSES[0].type_id);
        if (!CLASSES.some((item) => item.type_id === id)) return pageResult([], page, PAGE_SIZE, false);
        const [partition, partitionType] = id.split("$");
        const data = await request(API_HOST + "/webcast/web/partition/detail/room/v2/", {
          aid: 6383,
          app_name: "douyin_web",
          live_id: 1,
          device_platform: "web",
          language: "zh-CN",
          browser_language: "zh-CN",
          browser_platform: "Win32",
          browser_name: "Chrome",
          browser_version: "120.0.0.0",
          partition,
          partition_type: partitionType,
          count: PAGE_SIZE,
          offset: PAGE_SIZE * (page - 1),
          cookie_enabled: true,
          screen_width: 1920,
          screen_height: 1080
        }, await guestHeaders());
        if (Number(data?.status_code) !== 0 || !Array.isArray(data?.data?.data)) {
          throw Object.assign(new Error("抖音分类暂不可用"), { statusCode: 502 });
        }
        const list = [], seen = new Set();
        for (const item of data.data.data) {
          const room = item?.room;
          if (!room || isOffline(room)) continue;
          const reference = roomReference({ webRid: first(item.web_rid, room.owner?.web_rid, ""), roomId: room.id_str || room.id });
          const card = roomCard(reference, publicRoom(room));
          if (!card || seen.has(card.vod_id)) continue;
          seen.add(card.vod_id);
          remember(reference, room);
          list.push(card);
        }
        return pageResult(list, page, PAGE_SIZE, data.data.has_more ?? data.has_more, data.data.total);
      });
      fastify.post("/detail", async (requestBody) => {
        const input = requestBody.body?.id, ids = Array.isArray(input) ? input.slice(0, 4) : [input], list = [];
        for (const id of ids) {
          const reference = decodeRoomId(id);
          if (reference) list.push(roomDetail(reference, await getRoom(reference)));
        }
        return { list };
      });
      fastify.post("/search", async (requestBody) => {
        const body = requestBody.body || {}, page = pageNumber(body.page || body.pg), keyword = String(body.wd || "").trim();
        if (!keyword) return pageResult([], page, 20, false);
        const direct = decodeRoomId(keyword);
        if (direct) {
          const room = await getRoom(direct), card = roomCard(direct, room);
          return pageResult(page === 1 && card ? [card] : [], page, 20, false);
        }
        let data;
        try {
          data = await request(
            "https://www.douyin.com/aweme/v1/web/live/search/",
            {
              device_platform: "webapp",
              aid: 6383,
              channel: "channel_pc_web",
              search_channel: "aweme_live",
              search_source: "switch_tab",
              query_correct_type: 1,
              need_filter_settings: 1,
              list_type: "single",
              keyword,
              offset: 20 * (page - 1),
              count: 20,
              os_version: 10
            },
            { ...await guestHeaders(), Referer: "https://www.douyin.com/search/" + encodeURIComponent(keyword) + "?source=switch_tab&type=live" }
          );
        } catch {
          return { ...pageResult([], page, 20, false), message: "当前游客搜索不可用，请从分类进入直播间" };
        }
        if (!data || typeof data !== "object" || data.search_nil_info?.search_nil_type === "verify_check") {
          return { ...pageResult([], page, 20, false), message: "当前游客搜索不可用，请从分类进入直播间" };
        }
        const list = [], seen = new Set();
        for (const item of Array.isArray(data.data) ? data.data : []) {
          const result = searchRoom(item);
          if (!result || isOffline(result.room)) continue;
          const card = roomCard(result.reference, result.room);
          if (!card || seen.has(card.vod_id)) continue;
          seen.add(card.vod_id);
          remember(result.reference, result.room);
          list.push(card);
        }
        return pageResult(list, page, 20, data.has_more, data.total);
      });
      fastify.post("/play", async (requestBody) => {
        const reference = decodeRoomId(requestBody.body?.id);
        if (!reference) return { parse: 0, url: "", header: PLAY_HEADER, extra: { nodanmu: true } };
        const room = await getRoom(reference, true);
        if (isOffline(room)) throw Object.assign(new Error("该抖音房间已下播"), { statusCode: 410 });
        const selected = selectStream(room);
        if (!selected) throw Object.assign(new Error("抖音未返回公开媒体地址"), { statusCode: 502 });
        return { parse: 0, url: selected.url, format: selected.format, header: PLAY_HEADER, extra: { nodanmu: true } };
      });
    }
  };
}
var douyinlive_default = createSpider;
export {
  createSpider,
  decodeRoomId,
  douyinlive_default as default,
  encodeRoomId,
  roomCard,
  roomDetail,
  selectStream
};
