import axios from "axios";
var MOBILE = "https://m.ximalaya.com";
var WEB = "https://www.ximalaya.com";
var TRACK = "http://mobile.ximalaya.com";
var UA = "Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.120 Mobile Safari/537.36";
var CATEGORIES = [
  ["youshengshu", "有声书", 3],
  ["ertong", "儿童", 6],
  ["xiangsheng", "相声评书", 12],
  ["yinyue", "音乐", 2],
  ["lishi", "历史", 9],
  ["yule", "娱乐", 4],
  ["waiyu", "外语", 5],
  ["growth", "个人成长", 13],
  ["caijing", "商业财经", 8],
  ["guangbojv", "广播剧", 15],
  ["audiobook", "有声图书", 1001],
  ["humanities", "人文国学", 1002],
  ["hotspot", "热点", 1005],
  ["life", "生活", 1006],
  ["red", "新红色频道", 1054],
  ["mystery", "悬疑", 1061],
  ["jiankang", "健康", 1062],
  ["qiche", "汽车", 1065]
];
var PAGE_SIZE = 100;
var SORTS = [["综合排序", "1"], ["最多播放", "3"], ["最近更新", "2"]];
var BOOK_FILTERS = ["男频", "女频", "多人", "双人", "单人"];
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
var cover = (value) => /^https?:/.test(value || "") ? value : value ? "https://imagev2.xmcdn.com/" + String(value).replace(/^\/+/, "") : "";
var configSchema = {
  maxDetailPages: { label: "最多加载节目页数", type: "number", default: 20, description: "每页最多 200 个节目；超过限制会在详情标明已加载数量。" },
  searchBudgetMs: { label: "搜索总时间预算（毫秒）", type: "number", default: 12e3, description: "包含官方搜索和分类匹配，截止后返回已经获取的结果。" }
};
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const maxPages = Math.min(100, Math.max(1, Number(ctx.config?.maxDetailPages) || 20));
  const searchBudget = Math.min(3e4, Math.max(50, Number(ctx.config?.searchBudgetMs) || 12e3));
  const headers = { "User-Agent": UA, Accept: "application/json, text/plain, */*" };
  async function get(url, options = {}) {
    const response = await http.get(url, { ...options, headers: { ...headers, ...options.headers }, timeout: Math.max(1, Math.min(1e4, Number(options.timeout) || 1e4)), responseType: "json" });
    if (!response.data || typeof response.data !== "object") throw new Error("喜马拉雅响应不是 JSON");
    return response.data;
  }
  async function categoryPage(id, page, ext = {}, timeout = 1e4) {
    const categoryId = CATEGORIES.find(([key]) => key === id)?.[2];
    if (!categoryId) return { page, pagecount: 1, limit: PAGE_SIZE, total: 0, list: [] };
    const sort = SORTS.some(([, v]) => v === String(ext.sort)) ? Number(ext.sort) : 1;
    const params = { categoryId, pageNum: page, pageSize: PAGE_SIZE, sort };
    if (id === "youshengshu" && BOOK_FILTERS.includes(ext.class)) params.metadataValues = ext.class;
    const { data } = await get(MOBILE + "/revision/category/v2/albums", { timeout, params });
    if (!Array.isArray(data?.albums)) throw new Error("喜马拉雅分类暂不可用");
    const list = data.albums.filter((item) => item?.albumId && !item.isDeleted && !item.isPaid && !Number(item.vipType)).map((item) => ({ vod_id: String(item.albumId), vod_name: text(item.albumTitle), vod_pic: cover(item.albumCoverPath), vod_remarks: "免费" })).filter((item) => item.vod_name);
    const total = Number(data.total) || 0;
    const pagecount = total ? Math.ceil(total / PAGE_SIZE) : page + Number(data.albums.length >= PAGE_SIZE);
    return { page, pagecount, limit: PAGE_SIZE, total, list };
  }
  const trackUrl = (id, page = 0) => `${TRACK}/mobile/others/ca/album/track/${encodeURIComponent(id)}/true/${page}/200?albumId=${encodeURIComponent(id)}`;
  const trackSource = (track) => track.isPaid ? "" : track.playPathAacv164 || track.playPathAacv224 || track.playPath64 || track.playPath32 || "";
  const handlers = {
    init: async () => ({}),
    home: async () => {
      const sort = { key: "sort", name: "排序", init: "1", value: SORTS.map(([n, v]) => ({ n, v })) };
      const filters = Object.fromEntries(CATEGORIES.map(([id]) => [id, [sort]]));
      filters.youshengshu = [{ key: "class", name: "筛选", init: "", value: [{ n: "全部", v: "" }, ...BOOK_FILTERS.map((v) => ({ n: v, v }))] }, sort];
      return { class: CATEGORIES.map(([type_id, type_name]) => ({ type_id, type_name })), filters };
    },
    category: async ({ body = {} } = {}) => categoryPage(String(body.id || body.tid || "youshengshu"), pageOf(body), body.filters || body.extend || {}),
    detail: async ({ body = {} } = {}) => {
      const ids = Array.isArray(body.id) ? body.id : [body.id];
      const result = await Promise.allSettled(ids.filter((id) => /^\d+$/.test(String(id))).map(async (id) => {
        const deadline = Date.now() + 12e3;
        const signal = AbortSignal.timeout(12e3);
        const first = await get(trackUrl(id), { signal }), album = first.album || {}, pages = Math.max(1, Number(first.tracks?.maxPageId) || 1), entries = [];
        const lastPage = Math.min(pages, Math.floor(maxPages));
        const append = (data, page) => {
          for (const track of array(data.tracks?.list)) {
            const trackId = String(track.trackId || track.id || "");
            if (trackId && /^https?:\/\//i.test(trackSource(track))) entries.push({ id: trackId, title: text(track.title), page });
          }
        };
        append(first, 0);
        let failed = 0;
        for (let start = 2; start <= lastPage; start += 4) {
          const remaining = deadline - Date.now();
          if (remaining <= 0 || signal.aborted) {
            failed += lastPage - start + 1;
            break;
          }
          const jobs = Array.from({ length: Math.min(4, lastPage - start + 1) }, (_, offset) => start + offset);
          const results = await Promise.allSettled(jobs.map((page) => get(trackUrl(id, page), { timeout: remaining, signal })));
          results.forEach((entry, index) => entry.status === "fulfilled" ? append(entry.value, jobs[index]) : failed++);
        }
        const seen = new Set(), parts = [];
        for (const entry of entries) if (!seen.has(entry.id)) {
          seen.add(entry.id);
          parts.push(`${(entry.title || "节目").replace(/[$#]/g, " ")}$${encode({ album: String(id), track: entry.id, page: entry.page })}`);
        }
        const total = Number(first.tracks?.totalCount || album.tracks) || parts.length;
        return { vod_id: String(id), vod_name: text(album.title), vod_pic: text(album.coverLarge), vod_content: text(album.intro), vod_remarks: `${parts.length}个可播放节目${pages > maxPages ? `（共${total}个，已达加载上限）` : ""}${failed ? `（${failed}页暂时未加载）` : ""}`, vod_play_from: parts.length ? "喜马拉雅" : "", vod_play_url: parts.join("#") };
      }));
      return { list: result.filter((item) => item.status === "fulfilled" && item.value).map((item) => item.value) };
    },
    search: async ({ body = {} } = {}) => {
      const wd = text(body.wd || body.key), page = pageOf(body);
      if (!wd) return { page, pagecount: 1, limit: 30, list: [] };
      const deadline = Date.now() + searchBudget;
      const remaining = (maximum) => {
        const duration = deadline - Date.now();
        if (duration <= 0) throw Object.assign(new Error("搜索时间预算已耗尽"), { code: "SEARCH_BUDGET_EXHAUSTED" });
        return Math.min(maximum, duration);
      };
      let docs = [], total = 0;
      try {
        const bootstrap = await http.get(WEB + "/", { headers, timeout: remaining(3e3), responseType: "text" });
        const cookie = array(bootstrap.headers?.["set-cookie"]).map((item) => item.split(";")[0]).join("; ");
        const response = await get(WEB + "/revision/search/main", { timeout: remaining(4e3), params: { core: "album", kw: wd, page, rows: 30, condition: "relation", fq: "", paidFilter: false }, headers: { Referer: WEB + "/search/" + encodeURIComponent(wd), ...cookie ? { Cookie: cookie } : {} } });
        const data = response.data?.result?.response || response.data || {};
        docs = array(data.docs);
        total = Number(data.numFound || data.total) || 0;
      } catch {
      }
      const list = docs.filter((item) => !item.is_paid && !item.isPaid && !item.vipType).map((item) => ({ vod_id: String(item.id || item.albumId || ""), vod_name: text(item.title), vod_pic: cover(item.cover_path || item.coverPath || item.cover), vod_remarks: "免费" })).filter((item) => item.vod_id && item.vod_name);
      if (list.length || page > 1) return { page, pagecount: total ? Math.max(1, Math.ceil(total / 30)) : list.length >= 30 ? page + 1 : page, limit: 30, total, list };
      const seen = new Set(), fallback = [];
      for (let start = 0; start < CATEGORIES.length && fallback.length < 40 && Date.now() < deadline; start += 4) {
        const jobs = CATEGORIES.slice(start, start + 4).flatMap(([id]) => [1, 2].map((current) => categoryPage(id, current, {}, Math.max(1, deadline - Date.now()))));
        const results = await Promise.allSettled(jobs);
        for (const entry of results) if (entry.status === "fulfilled") {
          for (const item of entry.value.list) if (item.vod_name.toLowerCase().includes(wd.toLowerCase()) && !seen.has(item.vod_id) && fallback.length < 40) {
            seen.add(item.vod_id);
            fallback.push(item);
          }
        }
      }
      return { page, pagecount: 1, limit: 40, list: fallback, msg: "官方搜索无结果或暂时受限，返回已完成的分类前两页匹配" + (Date.now() >= deadline ? "（搜索时间预算已耗尽）" : "") };
    },
    play: async ({ body = {} } = {}) => {
      let payload;
      try {
        payload = JSON.parse(Buffer.from(String(body.id || ""), "base64url").toString());
      } catch {
        payload = {};
      }
      if (!/^\d+$/.test(payload.album || "") || !/^\d+$/.test(payload.track || "")) return { parse: 0, url: "", msg: "播放条目无效" };
      const data = await get(trackUrl(payload.album, Math.max(0, Number(payload.page) || 0)));
      const track = array(data.tracks?.list).find((item) => String(item.trackId || item.id) === payload.track), url = trackSource(track || {});
      return { parse: 0, url: /^https?:\/\//i.test(url) ? url : "", header: {}, ...url ? {} : { msg: "该节目暂无免费音频或链接已失效" } };
    }
  };
  return { meta: { key: "ximalaya", name: "喜马拉雅", type: 3, searchable: 1, filterable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request) => {
      try {
        return await handler(request);
      } catch (error) {
        ctx.logger?.warn?.(`喜马拉雅 ${name} 请求失败：${error.code || "UPSTREAM_ERROR"}`);
        return name === "play" ? { parse: 0, url: "", msg: "音频链接刷新失败，请重试" } : { page: pageOf(request.body), pagecount: pageOf(request.body), list: [], msg: "上游暂时不可用" };
      }
    });
  } };
}
export {
  configSchema,
  createSpider
};
