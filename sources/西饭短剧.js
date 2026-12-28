import axios from "axios";
var API = "https://xifan-api-cn.youlishipin.com/xifan/";
var HEADERS = { "User-Agent": "okhttp/4.10.0", "Content-Type": "application/json" };
var categories = [
  { type_id: "all", type_name: "精选" },
  { type_id: "city", type_name: "都市", categoryId: 68 },
  { type_id: "modern", type_name: "现代", categoryId: 68 },
  { type_id: "heroine", type_name: "大女主", categoryId: 80 }
];
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/<\/?tag>/gi, "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function decode(id) {
  try {
    const value = JSON.parse(Buffer.from(String(id), "base64url").toString());
    if (typeof value?.duanjuId === "string" && value.duanjuId && typeof value.source === "string" && value.source) return value;
  } catch {
  }
  return null;
}
function card(item) {
  const duanjuId = text(item?.duanjuId), source = text(item?.source), name = text(item?.title);
  if (!duanjuId || !source || !name) return null;
  return {
    vod_id: encode({ duanjuId, source }),
    vod_name: name,
    vod_pic: text(item.coverImageUrl),
    vod_content: text(item.desc),
    vod_remarks: item.total ? item.total + "集" + (item.updateStatus === "over" ? " 已完结" : "") : ""
  };
}
function playableEpisodes(data) {
  const episodes = new Map();
  for (const ep of array(data.episodeList)) {
    const index = Number(ep?.index);
    if (ep?.unlock !== true || !Number.isSafeInteger(index) || index < 1 || !text(ep.episodeId)) continue;
    if (!/^https?:\/\//i.test(ep.playUrl) || episodes.has(index)) continue;
    episodes.set(index, ep);
  }
  return [...episodes.values()].sort((a, b) => a.index - b.index);
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  async function request(path, params) {
    const { data } = await http.get(API + path, { params, headers: HEADERS, timeout: 12e3, responseType: "json" });
    if (data?.ret !== 0 || !data.result || typeof data.result !== "object") throw new Error("西饭接口响应异常");
    return data.result;
  }
  async function listing(body = {}, search = false) {
    const page = pageOf(body), limit = search ? 10 : 30;
    let data;
    if (search) {
      const keyword = text(body.wd || body.key);
      if (!keyword) return { page, pagecount: page, limit, list: [] };
      data = await request("search/getSearchList", { keyword, pageIndex: page });
    } else {
      const category = categories.find((item) => item.type_id === (body.id || body.tid)) || categories[0];
      data = await request("drama/portalPage", {
        reqType: "aggregationPage",
        offset: (page - 1) * limit,
        categoryVersion: 1,
        pageID: "page_theater",
        version: 2001001,
        appId: "drama",
        ...category.categoryId ? { categoryId: category.categoryId, categoryNames: category.type_name } : {}
      });
    }
    const cards = new Map();
    for (const group of array(data.elements)) {
      for (const entry of array(group?.contents)) {
        const vod = card(entry?.duanjuVo);
        if (vod) cards.set(vod.vod_id, vod);
      }
    }
    return { page, pagecount: data.hasMore && cards.size ? page + 1 : page, limit, list: [...cards.values()] };
  }
  async function fetchDrama({ duanjuId, source }) {
    const data = await request("drama/getDuanjuInfo", { duanjuId, source });
    if (text(data.duanjuId) !== duanjuId || text(data.source) !== source) throw new Error("剧集不匹配");
    return data;
  }
  async function detail(id) {
    const ref = decode(id);
    if (!ref) return null;
    const data = await fetchDrama(ref), vod = card(data);
    if (!vod) return null;
    const episodes = playableEpisodes(data);
    const parts = episodes.map((ep) => "第" + ep.index + "集$" + encode({ duanjuId: ref.duanjuId, source: ref.source, episodeId: text(ep.episodeId) }));
    if (episodes.length < Number(data.total)) vod.vod_remarks = "可播" + episodes.length + "集 / 共" + data.total + "集";
    return {
      ...vod,
      type_name: array(data.categories).join(" / "),
      vod_actor: array(data.actorList).map((actor) => text(actor?.name)).filter(Boolean).join(" / "),
      vod_play_from: parts.length ? "西饭短剧" : "",
      vod_play_url: parts.join("#")
    };
  }
  const handlers = {
    init: async () => ({}),
    home: async () => ({ class: categories.map(({ type_id, type_name }) => ({ type_id, type_name })), filters: {} }),
    category: async ({ body } = {}) => listing(body),
    search: async ({ body } = {}) => listing(body, true),
    detail: async ({ body = {} } = {}) => {
      const ids = Array.isArray(body.id) ? body.id : [body.id];
      const result = await Promise.allSettled(ids.map(detail));
      const list = result.filter((item) => item.status === "fulfilled" && item.value).map((item) => item.value);
      const failed = result.find((item) => item.status === "rejected");
      if (!list.length && failed) throw failed.reason;
      return { list };
    },
    play: async ({ body = {} } = {}) => {
      const ref = decode(body.id);
      if (typeof ref?.episodeId !== "string" || !ref.episodeId) return { parse: 0, url: "", msg: "播放条目无效" };
      const data = await fetchDrama(ref);
      const ep = playableEpisodes(data).find((item) => text(item.episodeId) === ref.episodeId);
      if (!ep) return { parse: 0, url: "", msg: "该剧集暂无可播放地址" };
      return { parse: 0, url: ep.playUrl, header: { "User-Agent": HEADERS["User-Agent"] }, extra: { nodanmu: true } };
    }
  };
  return { meta: { key: "manjuxifan", name: "西饭短剧", type: 3, searchable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request2) => {
      try {
        return await handler(request2);
      } catch (error) {
        ctx.logger?.warn?.("西饭短剧 " + name + " 请求失败：" + (error.code || "UPSTREAM_ERROR"));
        const msg = "西饭短剧暂时不可用";
        if (name === "play") return { parse: 0, url: "", msg };
        const page = pageOf(request2?.body);
        return { page, pagecount: page, list: [], msg };
      }
    });
  } };
}
export {
  createSpider
};
