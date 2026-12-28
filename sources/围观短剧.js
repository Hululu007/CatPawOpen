import axios from "axios";
var API = "https://api.drama.9ddm.com";
var HEADER = { "User-Agent": "okhttp/4.10.0", "Content-Type": "application/json" };
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
var SUBJECTS = ["全部", "都市", "古装", "家庭", "复仇", "动漫", "悬疑", "乡村", "奇幻", "年代", "喜剧", "职场", "玄幻", "异能", "民国", "爱情", "末世", "战神"];
var AUDIENCES = ["男频", "女频"];
var PAGE_SIZE = 30;
function decode(value) {
  try {
    return JSON.parse(Buffer.from(String(value), "base64url").toString()) || {};
  } catch {
    return {};
  }
}
var isUrl = (value) => typeof value === "string" && /^https?:\/\//i.test(value);
function choosePlayUrl(episode) {
  if (!episode || Number(episode.payStatus) > 0 || episode.showPayTip) return "";
  for (let settings of [episode.playSetting, episode.videoClarityList, episode.video264ClarityList]) {
    if (typeof settings === "string") {
      try {
        settings = JSON.parse(settings);
      } catch {
        continue;
      }
    }
    if (!settings) continue;
    if (Array.isArray(settings)) {
      const entries = settings.filter((item) => isUrl(item?.url) || isUrl(item?.playUrl));
      const best = entries.find((item) => /^(1080p|super|超清)$/i.test(item.clarity)) || entries[0];
      if (best) return isUrl(best.url) ? best.url : best.playUrl;
    } else {
      const url = [settings.super, settings.high, settings.normal, settings.url, settings.playUrl].find(isUrl);
      if (url) return url;
    }
  }
  return isUrl(episode.playUrl) ? episode.playUrl : "";
}
function home() {
  const classes = SUBJECTS.map((name) => ({ type_id: name === "全部" ? "all" : name, type_name: name }));
  const audience = { key: "audience", name: "受众", init: "", value: [{ n: "全部", v: "" }, ...AUDIENCES.map((v) => ({ n: v, v }))] };
  return { class: classes, filters: Object.fromEntries(classes.map((c) => [c.type_id, [audience]])) };
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  async function request(path, data) {
    const options = { headers: HEADER, timeout: 12e3, responseType: "json" };
    const response = data ? await http.post(API + path, data, options) : await http.get(API + path, options);
    const result = response.data;
    if (!Array.isArray(result?.data) || result.code != null && Number(result.code) !== 200) throw new Error("围观短剧响应异常");
    return result;
  }
  async function listing(body = {}, search = false) {
    const page = pageOf(body), wd = search ? text(body.wd || body.key) : "";
    if (search && !wd) return { page, pagecount: page, limit: PAGE_SIZE, list: [] };
    const params = { page, pageSize: PAGE_SIZE, searchWord: wd };
    if (!search) {
      const { audience } = body.filters || body.extend || {};
      const subject = body.id || body.tid;
      params.audience = AUDIENCES.includes(audience) ? audience : "全部受众";
      params.subject = SUBJECTS.includes(subject) && subject !== "全部" ? subject : "全部主题";
    }
    const { data } = await request("/drama/home/search?version_code=1500&os_type=1", params);
    const list = [];
    for (const item of data) {
      const id = text(item?.oneId), title = text(item?.title);
      if (!id || !title) continue;
      list.push({
        vod_id: encode({ id }),
        vod_name: title,
        vod_pic: text(item.vertPoster || item.horzPoster || item.horizonPoster),
        vod_remarks: item.episodeCount ? item.episodeCount + "集" : ""
      });
    }
    return { page, pagecount: data.length >= PAGE_SIZE ? page + 1 : page, limit: PAGE_SIZE, list };
  }
  async function fetchDrama(oneId) {
    const query = new URLSearchParams({ oneId, page: "1", pageSize: "1000" });
    const data = await request("/drama/home/shortVideoDetail?version_code=1000&os_type=1&" + query);
    if (data.oneId != null && String(data.oneId) !== oneId) throw new Error("围观短剧详情不匹配");
    const episodes = new Map();
    for (const [i, item] of data.data.entries()) {
      const url = choosePlayUrl(item);
      if (!url) continue;
      const order = Number(item.playOrder || item.episode || i + 1);
      if (!Number.isSafeInteger(order) || order < 1 || episodes.has(order)) continue;
      episodes.set(order, { order, url, episodeId: text(item.episodeOneId) });
    }
    return { data, episodes: [...episodes.values()].sort((a, b) => a.order - b.order) };
  }
  async function detail(id) {
    const ref = decode(id);
    if (typeof ref.id !== "string" || !ref.id) return null;
    const { data, episodes } = await fetchDrama(ref.id);
    const first = data.data[0] || {}, title = text(data.title || first.title || ref.name);
    if (!title) return null;
    const parts = episodes.map(({ order, episodeId }) => "第" + order + "集$" + encode({ oneId: ref.id, order, episodeId }));
    const total = Number(data.totalEpisodeCount || data.data.length);
    return {
      vod_id: id,
      vod_name: title,
      vod_pic: text(data.vertPoster || first.vertPoster || first.horzPoster || ref.pic),
      vod_content: text(data.description || ref.content),
      type_name: array(data.shortPlayTag).join(" / "),
      vod_remarks: parts.length < total ? "可播" + parts.length + "集 / 共" + total + "集" : parts.length + "集",
      vod_play_from: parts.length ? "围观短剧" : "",
      vod_play_url: parts.join("#")
    };
  }
  const handlers = {
    init: async () => ({}),
    home,
    category: async ({ body } = {}) => listing(body),
    search: async ({ body } = {}) => listing(body, true),
    detail: async ({ body = {} } = {}) => {
      const ids = Array.isArray(body.id) ? body.id : [body.id];
      const result = await Promise.allSettled([...new Set(ids.filter(Boolean))].map(detail));
      const list = result.filter((item) => item.status === "fulfilled" && item.value).map((item) => item.value);
      const failed = result.find((item) => item.status === "rejected");
      if (!list.length && failed) throw failed.reason;
      return { list };
    },
    play: async ({ body = {} } = {}) => {
      const { oneId, order, episodeId } = decode(body.id);
      if (typeof oneId !== "string" || !oneId || !Number.isSafeInteger(Number(order)) || Number(order) < 1) {
        return { parse: 0, url: "", msg: "播放条目无效" };
      }
      const { episodes } = await fetchDrama(oneId);
      const episode = episodes.find((item) => episodeId ? item.episodeId === episodeId : item.order === Number(order));
      if (!episode) return { parse: 0, url: "", msg: "该剧集暂无可播放地址" };
      return { parse: 0, url: episode.url, header: { "User-Agent": HEADER["User-Agent"] } };
    }
  };
  return { meta: { key: "weiguanduanju", name: "围观短剧", type: 3, searchable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request2) => {
      try {
        return await handler(request2);
      } catch (error) {
        ctx.logger?.warn?.(`围观短剧 ${name} 请求失败：${error.code || "UPSTREAM_ERROR"}`);
        return name === "play" ? { parse: 0, url: "", msg: "上游暂时不可用" } : { page: pageOf(request2?.body), pagecount: pageOf(request2?.body), list: [], msg: "上游暂时不可用" };
      }
    });
  } };
}
export {
  choosePlayUrl,
  createSpider
};
