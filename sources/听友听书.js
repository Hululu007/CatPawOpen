import axios from "axios";
var BASE = "https://tingyou.fm";
var API_HOSTS = ["https://appp.fdhtbz.cn/api/h5/listening", BASE + "/listening-api"];
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
var NOVELS = [["全部类型", ""], ["玄幻奇幻", "46"], ["武侠小说", "11"], ["言情通俗", "19"], ["相声小品", "21"], ["恐怖惊悚", "14"], ["官场商战", "17"], ["历史军事", "15"], ["百家讲坛", "9"], ["刑侦反腐", "16"], ["有声文学", "10"], ["人物纪实", "18"], ["广播剧", "36"], ["英文读物", "22"], ["轻音清心", "23"], ["二人转", "31"], ["健康养生", "33"], ["综艺娱乐", "34"], ["头条", "40"], ["戏曲", "38"], ["脱口秀", "41"], ["商业财经", "42"], ["亲子教育", "43"], ["教育培训", "44"], ["时尚生活", "45"], ["童话寓言", "20"], ["未分类", "47"]];
var STORYTELLERS = [["单田芳", "1"], ["刘兰芳", "2"], ["田连元", "3"], ["袁阔成", "4"], ["连丽如", "5"], ["孙一", "8"], ["王子封臣", "30"], ["马长辉", "25"], ["昊儒书场", "26"], ["王军", "27"], ["王玥波", "28"], ["石连君", "29"], ["粤语评书", "12"], ["关永超", "35"], ["张少佐", "6"], ["田战义", "7"], ["其他评书", "13"]];
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
var validId = (value) => /^[a-zA-Z0-9_-]{1,80}$/.test(String(value || ""));
var picture = (value) => String(value || "").startsWith("//") ? "https:" + value : text(value);
var SEARCH_LIMIT = 10;
var configSchema = { maxChapters: { label: "最多列出节目数", type: "number", default: 1e4, description: "超过上限的专辑会明确显示已列出数量。" } };
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const headers = { "User-Agent": UA, Referer: BASE + "/", Origin: BASE, Accept: "application/json, text/plain, */*" };
  const maxChapters = Math.min(2e4, Math.max(1, Math.trunc(Number(ctx.config?.maxChapters)) || configSchema.maxChapters.default));
  async function api(method, path, data, valid, timeout = 5e3) {
    let lastError;
    for (const host of API_HOSTS) try {
      const response = await http.request({ method, url: host + "/" + path.replace(/^\/+/, ""), ...method === "POST" ? { data, headers: { ...headers, "Content-Type": "application/json" } } : { headers }, responseType: "json", timeout });
      if (valid(response.data)) return response.data;
    } catch (error) {
      lastError = error;
    }
    if (lastError) throw lastError;
    return {};
  }
  function cards(raw) {
    return array(raw).filter((item) => item && validId(item.id) && text(item.title)).map((item) => ({ vod_id: String(item.id), vod_name: text(item.title), vod_pic: picture(item.cover_url), vod_remarks: [item.status === 1 ? "连载中" : item.status === 0 ? "已完结" : "", item.count ? `${item.count}集` : ""].filter(Boolean).join(" · ") }));
  }
  async function listing(body = {}) {
    const page = pageOf(body), ext = body.filters || body.extend || body.filter || {}, rawId = String(body.id || body.tid || "all");
    const params = { sort: String(ext.sort || "comprehensive"), page: String(page) };
    if (rawId !== "all") params.cat = rawId;
    if (ext.type || rawId === "评书") params.type = String(ext.type || "1");
    if (ext.status !== void 0 && ext.status !== null && ext.status !== "") params.status = String(ext.status);
    const response = await api("GET", "category?" + new URLSearchParams(params), void 0, (value) => Array.isArray(value?.data));
    const list = cards(response.data), pages = Number(response.pages) || 1, total = Number(response.total);
    return { page, pagecount: Math.max(1, pages), limit: 20, ...Number.isFinite(total) ? { total } : {}, list };
  }
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const sort = { key: "sort", name: "排序", init: "comprehensive", value: [["综合排序", "comprehensive"], ["播放最多", "popular"], ["最近更新", "updated"], ["最新发布", "new"]].map(([n, v]) => ({ n, v })) };
      const status = { key: "status", name: "状态", init: "", value: [{ n: "全部", v: "" }, { n: "连载中", v: "1" }, { n: "已完结", v: "0" }] };
      const type = (values, init = "") => ({ key: "type", name: "类型", init, value: values.map(([n, v]) => ({ n, v })) });
      return { class: [{ type_id: "all", type_name: "全部" }, { type_id: "有声小说", type_name: "有声小说" }, { type_id: "评书", type_name: "评书" }], filters: { all: [type([...NOVELS, ...STORYTELLERS]), sort, status], 有声小说: [type(NOVELS), sort, status], 评书: [type(STORYTELLERS, "1"), sort, status] } };
    },
    category: async ({ body } = {}) => listing(body),
    search: async ({ body = {} } = {}) => {
      const page = pageOf(body), keyword = text(body.wd || body.key);
      if (!keyword) return { page, pagecount: 1, limit: SEARCH_LIMIT, list: [] };
      const response = await api("POST", "search", { keyword, page }, (value) => Array.isArray(value?.results || value?.data));
      const list = cards(response.results || response.data);
      const total = Number(response.total);
      if (response.total != null && Number.isInteger(total) && total >= 0) {
        return { page, pagecount: Math.max(1, Math.ceil(total / SEARCH_LIMIT)), limit: SEARCH_LIMIT, total, list };
      }
      return { page, pagecount: response.has_more ? page + 1 : page, limit: SEARCH_LIMIT, list };
    },
    detail: async ({ body = {} } = {}) => {
      const ids = Array.isArray(body.id) ? body.id : [body.id];
      const result = await Promise.allSettled(ids.filter(validId).map(async (id) => {
        const album = await api("GET", "album/" + id, void 0, (value) => !!value?.id, 3e3);
        if (!album.id) return null;
        const data = await api("GET", "chapters/" + id, void 0, (value) => Array.isArray(value?.chapters), 3e3).catch(() => ({}));
        const seen = new Set();
        let chapters = [];
        for (const item of array(data.chapters)) {
          const index = Number(item?.index);
          if (!Number.isSafeInteger(index) || index < 1 || seen.has(index)) continue;
          seen.add(index);
          chapters.push({ index, title: text(item.title) });
        }
        chapters.sort((a, b) => a.index - b.index);
        const total = Math.max(chapters.length, parseInt(data.count, 10) || parseInt(album.count, 10) || 0);
        if (!chapters.length && total) chapters = Array.from({ length: Math.min(total, maxChapters) }, (_, index) => ({ index: index + 1, title: `第${index + 1}集` }));
        const parts = chapters.slice(0, maxChapters).map((item) => `${(item.title || `第${item.index}集`).replace(/[$#]/g, " ")}$${encode({ album: String(id), chapter: item.index })}`);
        return { vod_id: String(id), vod_name: text(album.title), vod_pic: picture(album.cover_url), type_name: [text(album.type), text(album.cat)].filter(Boolean).join("/"), vod_actor: [text(album.author), text(album.teller)].filter((value, index, values) => value && values.indexOf(value) === index).join(" / "), vod_content: text(album.synopsis), vod_remarks: [album.status === 1 ? "连载中" : album.status === 0 ? "已完结" : "", `${parts.length}个节目${total > parts.length ? `（共${total}个）` : ""}`].filter(Boolean).join(" · "), vod_play_from: parts.length ? "听友听书" : "", vod_play_url: parts.join("#") };
      }));
      return { list: result.filter((item) => item.status === "fulfilled" && item.value).map((item) => item.value) };
    },
    play: async ({ body = {} } = {}) => {
      let payload;
      try {
        payload = JSON.parse(Buffer.from(String(body.id || ""), "base64url").toString());
      } catch {
        payload = {};
      }
      if (!validId(payload.album) || !Number.isInteger(payload.chapter) || payload.chapter < 1) return { parse: 0, url: "", msg: "播放条目无效" };
      const response = await api("POST", "play", { album_id: payload.album, chapter_idx: payload.chapter }, (value) => /^https?:\/\//i.test(value?.play_url || ""), 6e3);
      const url = text(response.play_url);
      return /^https?:\/\//i.test(url) ? { parse: 0, url, header: headers } : { parse: 1, url: BASE + "/listening/album/" + encodeURIComponent(payload.album), header: headers, msg: "上游未返回音频直链，打开专辑页" };
    }
  };
  return { meta: { key: "tingyou", name: "听友听书", type: 3, searchable: 1, filterable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request) => {
      try {
        return await handler(request);
      } catch (error) {
        ctx.logger?.warn?.(`听友听书 ${name} 请求失败：${error.code || "UPSTREAM_ERROR"}`);
        return name === "play" ? { parse: 0, url: "", msg: "音频链接暂时不可用" } : { page: pageOf(request.body), pagecount: pageOf(request.body), list: [], msg: "上游暂时不可用" };
      }
    });
  } };
}
export {
  configSchema,
  createSpider
};
