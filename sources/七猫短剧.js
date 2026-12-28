import axios from "axios";
var API = "https://api.suyanw.cn/api/qimao_duanju.php";
var TOPICS = ["总裁", "重生", "逆袭", "古装", "穿越", "闪婚", "甜宠", "战神", "神医", "乡村", "萌宝", "玄幻", "悬疑", "都市", "漫剧"];
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
var validId = (id) => /^[1-9]\d*$/.test(id);
function episodes(item) {
  const byNumber = new Map();
  if (Number(item.is_off) === 1) return [];
  for (const ep of array(item.play_list)) {
    const sort = Number(ep?.sort);
    if (!Number.isSafeInteger(sort) || sort <= 0 || byNumber.has(sort)) continue;
    if (Number(ep.status) !== 1 || !/^https?:\/\//i.test(ep.video_url)) continue;
    byNumber.set(sort, { sort, video: text(ep.video_id), url: ep.video_url });
  }
  return [...byNumber.values()].sort((a, b) => a.sort - b.sort);
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  async function get(params) {
    const response = await http.get(API, { params, timeout: 1e4, responseType: "json" });
    const data = response.data?.data;
    if (!data || typeof data !== "object" || response.data.errors) throw new Error("七猫短剧响应无数据");
    return data;
  }
  async function listing(name, page) {
    if (!name) return { page, pagecount: page, list: [] };
    const data = await get({ name, page });
    if (!Array.isArray(data.list) && Number(data.is_list_have_results) !== 0) throw new Error("七猫短剧列表异常");
    const results = new Map();
    for (const item of array(data.list)) {
      const id = text(item?.id), title = text(item?.title);
      if (!validId(id) || !title || Number(item.is_reservation) === 1) continue;
      results.set(id, { vod_id: id, vod_name: title, vod_pic: text(item.image_link), vod_remarks: text(item.total_num) });
    }
    const list = [...results.values()];
    const last = Number(data.meta?.total_pages || data.meta?.next_page);
    const pagecount = list.length && Number.isSafeInteger(last) && last > page ? last : page;
    return { page, pagecount, limit: 10, list };
  }
  async function fetchDrama(id) {
    const item = await get({ id });
    if (text(item.playlet_id) !== id || !text(item.title)) throw new Error("七猫短剧详情不匹配");
    return item;
  }
  async function detail(id) {
    const item = await fetchDrama(id);
    const parts = episodes(item).map(({ sort, video }) => "第" + sort + "集$" + encode({ playlet: id, video, sort }));
    const total = Number(item.total_episode_num);
    return {
      vod_id: id,
      vod_name: text(item.title),
      vod_pic: text(item.image_link),
      vod_content: text(item.intro),
      type_name: text(item.tags),
      vod_remarks: parts.length < total ? "可播" + parts.length + "集 / 共" + total + "集" : parts.length + "集",
      vod_play_from: parts.length ? "七猫短剧" : "",
      vod_play_url: parts.join("#")
    };
  }
  const handlers = {
    init: async () => ({}),
    home: async () => ({ class: TOPICS.map((name) => ({ type_id: name, type_name: name })), filters: {} }),
    category: async ({ body = {} } = {}) => {
      const name = body.id || body.tid;
      return listing(TOPICS.includes(name) ? name : TOPICS[0], pageOf(body));
    },
    search: async ({ body = {} } = {}) => listing(text(body.wd || body.key), pageOf(body)),
    detail: async ({ body = {} } = {}) => {
      const ids = (Array.isArray(body.id) ? body.id : [body.id]).map(String).filter(validId);
      const result = await Promise.allSettled([...new Set(ids)].map(detail));
      const list = result.filter((item) => item.status === "fulfilled").map((item) => item.value);
      if (!list.length && result.length) throw result[0].reason;
      return { list };
    },
    play: async ({ body = {} } = {}) => {
      let payload;
      try {
        payload = JSON.parse(Buffer.from(String(body.id || ""), "base64url").toString());
      } catch {
        payload = {};
      }
      const id = payload?.playlet, sort = Number(payload?.sort);
      if (typeof id !== "string" || !validId(id) || !Number.isSafeInteger(sort) || sort < 1) {
        return { parse: 0, url: "", msg: "播放条目无效" };
      }
      const available = episodes(await fetchDrama(id));
      const ep = available.find((item) => payload.video ? item.video === payload.video : item.sort === sort);
      return ep ? { parse: 0, url: ep.url } : { parse: 0, url: "", msg: "该剧集暂无可播放地址" };
    }
  };
  return { meta: { key: "duanjuqimiao", name: "七猫短剧", type: 3, searchable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request) => {
      try {
        return await handler(request);
      } catch (error) {
        ctx.logger?.warn?.(`七猫短剧 ${name} 请求失败：${error.code || "UPSTREAM_ERROR"}`);
        const msg = "七猫短剧暂时不可用";
        if (name === "play") return { parse: 0, url: "", msg };
        const page = pageOf(request?.body);
        return { page, pagecount: page, list: [], msg };
      }
    });
  } };
}
export {
  createSpider
};
