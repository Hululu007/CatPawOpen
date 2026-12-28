import axios from "axios";
var USER_AGENT = "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
var DEFAULT_HOST = "https://huashijie.tv";
var LIMIT = 100;
var configSchema = {
  baseUrl: { label: "站点地址", type: "text", default: "https://huashijie.tv" }
};
function hostUrl(value) {
  const url = new URL(String(value || DEFAULT_HOST).trim());
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error("华视界站点地址无效");
  return url.origin;
}
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var cleanName = (value) => String(value || "").replace(/[$#]/g, " ").trim();
var allowed = (item) => item && !/XXX/i.test(String(item.cate_name || "")) && (item.web_playable == null || Number(item.web_playable) === 1);
var searchName = (value) => String(value || "").toLowerCase().replace(/[\s-]+/g, "").replace(/^央视/, "cctv");
var mediaUrl = (value) => {
  try {
    const url = new URL(String(value || ""));
    return /^https?:$/.test(url.protocol) && (/\.(?:m3u8|mp4|flv)$/i.test(url.pathname) || url.pathname === "/live_resolve.php") ? url.href : "";
  } catch {
    return "";
  }
};
function encodePlayId(url, liveId = "") {
  return Buffer.from(JSON.stringify({ url, liveId }), "utf8").toString("base64url");
}
function decodePlayId(id) {
  try {
    const value = JSON.parse(Buffer.from(String(id || ""), "base64url").toString("utf8"));
    return mediaUrl(value.url);
  } catch {
    return "";
  }
}
function channelPicture(item, host) {
  const pic = String(item.live_pic || "").trim();
  if (pic) {
    try {
      const url = new URL(pic, host);
      if (/^https?:$/.test(url.protocol)) return url.href;
    } catch {
    }
  }
  const name = String(item.live_name || "").trim();
  if (!/^(?:CCTV-?\d{1,2}\+?|[\u4e00-\u9fff]{2,6}卫视)$/.test(name)) return "";
  return "https://raw.githubusercontent.com/fanmingming/live/main/tv/" + encodeURIComponent(name.replace("-", "")) + ".png";
}
function channelCard(item, host = DEFAULT_HOST) {
  return {
    vod_id: String(item.live_id || ""),
    vod_name: String(item.live_name || ""),
    vod_pic: channelPicture(item, host),
    vod_remarks: String(item.cate_name || "直播"),
    style: { type: "rect", ratio: 1.78 }
  };
}
function channelDetail(info, host = DEFAULT_HOST) {
  const sources = [], urls = [];
  for (const line of Array.isArray(info.live_url_list) ? info.live_url_list : []) {
    const url = mediaUrl(line?.url);
    if (!url) continue;
    sources.push(cleanName(line.name) || `线路${sources.length + 1}`);
    urls.push(`${cleanName(info.live_name) || "直播"}$${encodePlayId(url, String(info.live_id))}`);
  }
  return {
    ...channelCard(info, host),
    type_name: String(info.cate_name || ""),
    vod_content: String(info.live_blurb || info.live_content || ""),
    vod_play_from: sources.join("$$$"),
    vod_play_url: urls.join("$$$")
  };
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const host = hostUrl(ctx.config?.baseUrl);
  const header = { "User-Agent": USER_AGENT, Referer: `${host}/` };
  let categories, categoryAt = 0, categoryPromise;
  let searchList, searchAt = 0, searchPromise;
  async function getJson(path, params = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await http.get(`${host}/api.php/live/${path}`, {
          params,
          headers: { ...header, Accept: "application/json" },
          timeout: 9e3,
          maxContentLength: 3 * 1024 * 1024
        });
        const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
        if (path === "get_detail" ? !data?.info : !Array.isArray(data?.list)) throw new Error("invalid response");
        return data;
      } catch (error) {
        if (attempt === 1 || error.response?.status && error.response.status < 500) {
          throw Object.assign(new Error("华视界频道接口暂不可用"), { statusCode: 502 });
        }
      }
    }
  }
  async function getCategories() {
    if (categories && Date.now() - categoryAt < 10 * 60 * 1e3) return categories;
    if (!categoryPromise) categoryPromise = getJson("get_category").then((data) => {
      categories = data.list.filter((item) => allowed(item) && Number(item.web_playable) === 1).map((item) => ({ type_id: String(item.cate_id ?? ""), type_name: String(item.cate_name || "") })).filter((item) => item.type_id && item.type_name);
      categoryAt = Date.now();
      return categories;
    }).finally(() => {
      categoryPromise = void 0;
    });
    return categoryPromise;
  }
  async function channelPage(id, offset, limit) {
    const data = await getJson("get_list", { cate_id: id, limit, offset, orderby: "sort" });
    const list = data.list.filter((item) => allowed(item) && item.live_id && item.live_name && (item.cate_id == null || String(item.cate_id) === id)).map((item) => channelCard(item, host));
    const total = Math.max(0, Number(data.total) || 0);
    const count = data.list.length;
    return { list, total, count, hasMore: count > 0 && (total ? offset + count < total : count === limit) };
  }
  async function getSearchList() {
    if (searchList && Date.now() - searchAt < 5 * 60 * 1e3) return searchList;
    if (!searchPromise) searchPromise = (async () => {
      const channels = new Map();
      for (const { type_id } of await getCategories()) {
        let offset = 0;
        for (let page = 0; page < 4; page++) {
          const result = await channelPage(type_id, offset, 500);
          for (const item of result.list) channels.set(item.vod_id, item);
          if (!result.hasMore) break;
          offset += result.count;
        }
      }
      searchList = [...channels.values()];
      searchAt = Date.now();
      return searchList;
    })().finally(() => {
      searchPromise = void 0;
    });
    return searchPromise;
  }
  return {
    meta: { key: "huashijie", name: "华视界直播", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        categories = searchList = void 0;
        categoryAt = searchAt = 0;
        return {};
      });
      fastify.post("/home", async () => ({ class: await getCategories(), filters: {} }));
      fastify.post("/category", async (request) => {
        const body = request.body || {}, page = pageNumber(body.page || body.pg);
        const id = String(body.id || body.tid || "");
        if (!(await getCategories()).some((item) => item.type_id === id)) return { page, pagecount: 1, limit: LIMIT, total: 0, list: [] };
        const { list, total, hasMore } = await channelPage(id, (page - 1) * LIMIT, LIMIT);
        const pagecount = total ? Math.ceil(total / LIMIT) : page + Number(hasMore);
        return { page, pagecount, limit: LIMIT, ...total ? { total } : {}, list };
      });
      fastify.post("/detail", async (request) => {
        const id = String(Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id || "");
        if (!/^\d+$/.test(id)) return { list: [] };
        const data = await getJson("get_detail", { live_id: id });
        const info = data.info;
        if (String(info.live_id) !== id || !allowed(info)) return { list: [] };
        if (info.cate_id != null && !(await getCategories()).some((item) => item.type_id === String(info.cate_id))) return { list: [] };
        const detail = channelDetail(info, host);
        return { list: detail.vod_play_url ? [detail] : [] };
      });
      fastify.post("/search", async (request) => {
        const page = pageNumber(request.body?.page || request.body?.pg), keyword = searchName(request.body?.wd);
        const hits = keyword ? (await getSearchList()).filter((item) => searchName(item.vod_name).includes(keyword)) : [];
        return { page, pagecount: Math.max(1, Math.ceil(hits.length / 50)), limit: 50, total: hits.length, list: hits.slice((page - 1) * 50, page * 50) };
      });
      fastify.post("/play", async (request) => {
        const url = decodePlayId(request.body?.id);
        return { parse: 0, url, header, .../\.m3u8|\/live_resolve\.php/i.test(url) ? { format: "hls" } : {}, extra: { nodanmu: true } };
      });
    }
  };
}
var huashijie_default = createSpider;
export {
  channelCard,
  channelDetail,
  configSchema,
  createSpider,
  decodePlayId,
  huashijie_default as default,
  encodePlayId
};
