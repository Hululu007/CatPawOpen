import axios from "axios";
var API = "https://sv.baidu.com";
var UA = "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 haokan/7.80.0.18 Talos/1.8.7";
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
var configSchema = {
  cookie: { label: "公开访问 Cookie（可选）", type: "password", default: "", description: "默认匿名访问；仅在上游要求时填写自己的 Cookie。" }
};
function decodeId(id) {
  try {
    return JSON.parse(Buffer.from(String(id), "base64url").toString()) || {};
  } catch {
    return {};
  }
}
function chooseClarity(items) {
  const list = array(items).filter((item) => /^https?:\/\//i.test(item?.url || ""));
  return list.find((item) => item.key === "1080p")?.url || list.find((item) => item.key === "sc")?.url || list[0]?.url || "";
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const headers = { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded; charset=utf-8", "Talos-Module-Version": "1.0.71.1", "Talos-Module-Name": "shortDrama" };
  if (text(ctx.config?.cookie)) headers.Cookie = text(ctx.config.cookie);
  async function request(path, data) {
    const response = await http.post(API + path, new URLSearchParams(data).toString(), { headers, timeout: 12e3, responseType: "json" });
    if (!response.data || typeof response.data !== "object") throw new Error("好看短剧响应不是 JSON");
    return response.data;
  }
  const catalog = new Map();
  function cards(raw) {
    const list = new Map();
    for (const item of array(raw)) {
      const playlet = text(item?.playlet_id || item?.id), name = text(item?.playlet_title || item?.title);
      if (!playlet || !name) continue;
      const vod = {
        vod_id: encode({ playlet, vid: text(item.progress_vid) }),
        vod_name: name,
        vod_pic: text(item.playlet_poster || item.cover_url),
        vod_remarks: text(item.episodes_num_text || item.tag)
      };
      list.set(playlet, vod);
      catalog.delete(playlet);
      catalog.set(playlet, vod);
      if (catalog.size > 500) catalog.delete(catalog.keys().next().value);
    }
    return [...list.values()];
  }
  async function shelf() {
    const { data } = await request("/haokan/ui-feed/playletShelfFeed?osbranch=a0", { from: "feed" });
    cards(data?.playlet_banner);
    cards(data?.playlet_feed_tags?.list);
    return data || {};
  }
  async function categoryPage(tag, page, limit) {
    const { data } = await request("/haokan/ui-feed/playletTagsFeed?osbranch=a0", { tag_id: tag, rn: String(limit), pn: String(page) });
    const list = cards(data?.list);
    const hasMore = data?.has_more == null ? list.length >= limit : Number(data.has_more) === 1;
    return { page, pagecount: hasMore && list.length ? page + 1 : page, limit, list };
  }
  let warmup, refreshedAt = 0;
  async function searchCatalog(wd) {
    const keyword = wd.toLowerCase();
    const match = () => [...catalog.values()].filter((vod) => vod.vod_name.toLowerCase().includes(keyword));
    const found = match();
    if (found.length || Date.now() - refreshedAt < 3e5) return found;
    if (!warmup) {
      warmup = Promise.allSettled([shelf(), categoryPage("3", 1, 20), categoryPage("4", 1, 20)]).then((results) => {
        if (results.every((item) => item.status === "rejected")) throw results[0].reason;
        refreshedAt = Date.now();
      }).finally(() => {
        warmup = null;
      });
    }
    await warmup;
    return match();
  }
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const data = await shelf();
      const classes = new Map();
      const tags = array(data.playlet_shelf_filter_panel).flatMap((group) => array(group?.tag_list));
      for (const item of [...array(data.playlet_tags), ...tags]) {
        if (item?.tag_id && item.name) classes.set(String(item.tag_id), { type_id: String(item.tag_id), type_name: text(item.name) });
      }
      return { class: [...classes.values()], filters: {} };
    },
    category: async ({ body = {} } = {}) => {
      const ext = body.filters || body.extend || {};
      return categoryPage(ext.cateId || body.id || body.tid || "1", pageOf(body), 9);
    },
    search: async ({ body = {} } = {}) => {
      const page = pageOf(body), wd = text(body.wd || body.key);
      if (!wd || page > 1) return { page, pagecount: 1, list: [] };
      const response = await request("/haokan/ui-interact/playlet/search/sugs?osbranch=a0", { search_word: wd }).catch(() => null);
      const list = cards(response?.data);
      return { page, pagecount: 1, list: list.length ? list : await searchCatalog(wd) };
    },
    detail: async ({ body = {} } = {}) => {
      const ids = array(body.id).length ? body.id : [body.id];
      const result = await Promise.allSettled(ids.filter(Boolean).map(async (id) => {
        const payload = decodeId(id), playlet = text(payload.playlet);
        if (!playlet) return null;
        let vid = text(payload.vid);
        if (!vid) {
          const inner = new URLSearchParams({ enable_enter_playlet: "0", seek_time: "0", hotspot: "0", auto_show_hot_point_panel: "0", type: "playlet", commonlist_id: String(Date.now()), scene: "", vid: "", enable_atlas: "0", mark_pn: "", uk: "", ctime: "0", from: "playlet_new", id: playlet, rn: "10", pn: "1", direction: "3" }).toString();
          const data2 = await request("/appui/api?osbranch=a0", { "video/commonlist": inner });
          const first = data2["video/commonlist"]?.data?.results?.[0];
          vid = text(first?.content?.vid || first?.vid);
        }
        if (!vid) return null;
        const response = await request("/haokan/ui-video/playlet/rec/detail?osbranch=a0", { vid, playlet_id: playlet });
        const data = response.data || {}, episodes = array(data.vid_list).filter(Boolean);
        return { vod_id: String(id), vod_name: text(data.playlet_title), vod_pic: text(data.playlet_poster), vod_content: text(data.description), vod_remarks: `${episodes.length}集`, vod_play_from: episodes.length ? "百度好看" : "", vod_play_url: episodes.map((episode, index) => `第${index + 1}集$${encode({ vid: String(episode), playlet })}`).join("#") };
      }));
      return { list: result.filter((item) => item.status === "fulfilled" && item.value).map((item) => item.value) };
    },
    play: async ({ body = {} } = {}) => {
      const payload = decodeId(body.id);
      if (!payload.vid || !payload.playlet) return { parse: 0, url: "", msg: "播放条目无效" };
      const inner = new URLSearchParams({ method: "post", vid: payload.vid, immersive_mode: "v4_5", tplname: "feed_small_video", tag: "playlet_talos", tab: "detail", external_from: "", is_dp_video: "0", immersive_square_type: "3", video_set_id: payload.playlet, play_screen_type: "1", play_volume_type: "2", play_external_device_type: "1" }).toString();
      const response = await request("/appui/api?osbranch=a0", { "video/relate": inner });
      const url = chooseClarity(response["video/relate"]?.data?.cur_video?.clarityUrl);
      return { parse: 0, url, header: { "User-Agent": UA }, ...url ? {} : { msg: "上游未返回媒体地址" } };
    }
  };
  return { meta: { key: "baiduduanju", name: "百度好看短剧", type: 3, searchable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request2) => {
      try {
        return await handler(request2);
      } catch (error) {
        ctx.logger?.warn?.(`百度好看短剧 ${name} 请求失败：${error.code || "UPSTREAM_ERROR"}`);
        return name === "home" ? { class: [], filters: {} } : name === "play" ? { parse: 0, url: "", msg: "上游暂时不可用" } : name === "init" ? {} : { page: pageOf(request2.body), pagecount: pageOf(request2.body), list: [], msg: "上游暂时不可用" };
      }
    });
  } };
}
export {
  chooseClarity,
  configSchema,
  createSpider,
  decodeId
};
