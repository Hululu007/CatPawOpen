import axios from "axios";
var MOBILE = "https://m.qingting.fm";
var WEBAPI = "https://webapi.qtfm.cn";
var SEARCH = "https://search.qtfm.cn";
var UA = "Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
var CATEGORIES = [["521", "小说"], ["1599", "儿童故事"], ["3613", "文化"], ["529", "情感故事"], ["537", "教育"], ["531", "历史"], ["3251", "脱口秀"], ["3496", "评书"]];
var array = (value) => Array.isArray(value) ? value : [];
var text = (value) => String(value ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
var pageOf = (body) => Math.max(1, parseInt(body?.page || body?.pg, 10) || 1);
var encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
var configSchema = { maxDetailPages: { label: "最多加载节目页数", type: "number", default: 20, description: "每页 30 个节目；超出时会在详情显示已加载数量。" } };
function parseStores(html) {
  const value = String(html || ""), marker = value.indexOf("__initStores");
  if (marker < 0) return {};
  const start = value.indexOf("{", marker);
  if (start < 0) return {};
  let depth = 0, quoted = false, escaped = false;
  for (let index = start; index < value.length; index++) {
    const char = value[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try {
        return JSON.parse(value.slice(start, index + 1));
      } catch {
        return {};
      }
    }
  }
  return {};
}
function channelId(value) {
  return String(value || "").match(/\/vchannels\/(\d+)/)?.[1] || String(value || "").match(/channel_id=(\d+)/)?.[1] || "";
}
function audioUrl(html) {
  const match = String(html || "").match(/"audioUrl"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (!match) return "";
  let url;
  try {
    url = JSON.parse('"' + match[1] + '"');
  } catch {
    return "";
  }
  try {
    url = decodeURIComponent(url);
  } catch {
  }
  return /^https?:\/\//i.test(url) ? url : "";
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const headers = { "User-Agent": UA, Referer: MOBILE + "/", Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
  const maxPages = Math.min(100, Math.max(1, Number(ctx.config?.maxDetailPages) || 20));
  async function get(url, json = true) {
    const response = await http.get(url, { headers, timeout: 12e3, responseType: json ? "json" : "text" });
    if (json && (!response.data || typeof response.data !== "object")) throw new Error("蜻蜓FM响应不是 JSON");
    return response.data;
  }
  const card = (item) => ({ vod_id: String(item.id || item.channelId || channelId(item.urlScheme) || channelId(item.programUrl) || ""), vod_name: text(item.title || item.name), vod_pic: text(item.imgUrl || item.cover).replace(/!\d+$/, ""), vod_remarks: text(item.playCnt || item.playCount || item.playcount) });
  const categories = new Map();
  async function loadCategory(id) {
    const stores = parseStores(await get(MOBILE + "/categories/" + id + "/", false));
    const raw = array(stores.CatStore?.recommend).flatMap((item) => Array.isArray(item.data) ? item.data : array(item.data?.data));
    const seen = new Set(), all = [];
    for (const item of raw) {
      if (!item || item.free === false) continue;
      const value = card(item);
      if (!/^[0-9]+$/.test(value.vod_id) || !value.vod_name || seen.has(value.vod_id)) continue;
      seen.add(value.vod_id);
      all.push(value);
    }
    if (!all.length && !stores.CatStore) throw new Error("蜻蜓FM分类暂不可用");
    return all;
  }
  async function categoryItems(id) {
    const cached = categories.get(id);
    if (cached && cached.expires > Date.now()) return cached.items;
    const items = loadCategory(id);
    categories.set(id, { items, expires: Date.now() + 5 * 60 * 1e3 });
    try {
      return await items;
    } catch (error) {
      if (categories.get(id)?.items === items) categories.delete(id);
      throw error;
    }
  }
  const handlers = {
    init: async () => {
      categories.clear();
      return {};
    },
    home: async () => {
      let list = [];
      for (const path of ["/api/mobile/homepage/new", "/api/mobile/rank/hotSaleWeekly"]) {
        try {
          const response = await get(WEBAPI + path);
          list = array(response.rankinglist).map(card).filter((item) => item.vod_id && item.vod_name);
        } catch {
        }
        if (list.length) break;
      }
      return { class: CATEGORIES.map(([type_id, type_name]) => ({ type_id, type_name })), filters: {}, list };
    },
    category: async ({ body = {} } = {}) => {
      const page = pageOf(body), id = String(body.id || body.tid || "521");
      if (!CATEGORIES.some(([key]) => key === id)) return { page, pagecount: 1, limit: 30, list: [] };
      const all = await categoryItems(id);
      return { page, pagecount: Math.max(1, Math.ceil(all.length / 30)), limit: 30, total: all.length, list: all.slice((page - 1) * 30, page * 30) };
    },
    search: async ({ body = {} } = {}) => {
      const page = pageOf(body), wd = text(body.wd || body.key);
      if (!wd) return { page, pagecount: 1, limit: 20, list: [] };
      let list = [], total = 0;
      for (const include of ["channel_ondemand", "program"]) {
        const response = await get(SEARCH + "/v3/search?" + new URLSearchParams({ include, k: wd, page: String(page), pagesize: "20" }));
        const data = response.data?.data || {}, seen = new Set();
        total = Number(data.numFound ?? data.total ?? data.totalCount) || 0;
        for (const doc of array(data.docs)) {
          const id = String(doc?.parent_id || (include === "channel_ondemand" ? doc?.id : "") || "");
          if (!/^[0-9]+$/.test(id) || seen.has(id)) continue;
          const title = doc.parent_id ? text(doc.description || doc.title).replace(/^来自专辑《(.*)》$/, "$1") : text(doc.title);
          if (!title) continue;
          seen.add(id);
          list.push({
            vod_id: id,
            vod_name: title,
            vod_pic: text(doc.cover),
            vod_remarks: [text(doc.podcaster), text(doc.playcount)].filter(Boolean).join(" · ")
          });
        }
        if (list.length || total > 0) break;
      }
      return { page, pagecount: total ? Math.max(1, Math.ceil(total / 20)) : list.length >= 20 ? page + 1 : page, limit: 20, ...total ? { total } : {}, list };
    },
    detail: async ({ body = {} } = {}) => {
      const ids = Array.isArray(body.id) ? body.id : [body.id];
      const result = await Promise.allSettled(ids.filter((id) => /^\d+$/.test(String(id))).map(async (id) => {
        const response = await get(WEBAPI + "/api/mobile/channels/" + id), info = response.channel || response || {};
        const first = await get(WEBAPI + "/api/mobile/player/channels/" + id + "/pages/1");
        const total = Number(first.total) || 0, pages = Math.max(1, Math.ceil(total / 30)), raw = array(first.programs).slice();
        let failed = 0;
        for (let start = 2; start <= Math.min(maxPages, pages); start += 4) {
          const jobs = Array.from({ length: Math.min(4, Math.min(maxPages, pages) - start + 1) }, (_, index) => start + index);
          const results = await Promise.allSettled(jobs.map((page) => get(WEBAPI + "/api/mobile/player/channels/" + id + "/pages/" + page)));
          for (const entry of results) if (entry.status === "fulfilled") raw.push(...array(entry.value.programs));
          else failed++;
        }
        const seen = new Set(), parts = [];
        for (const program of raw) {
          const pid = String(program.programId || program.program_id || "");
          if (pid && !seen.has(pid)) {
            seen.add(pid);
            parts.push(`${text(program.title).replace(/[$#]/g, " ") || "节目"}$${encode({ channel: String(id), program: pid })}`);
          }
        }
        return { vod_id: String(id), vod_name: text(info.title), vod_pic: text(info.cover || info.img), vod_content: text(info.description || info.desc), vod_remarks: `${parts.length}个节目${pages > maxPages ? `（共${total}个，已达加载上限）` : ""}${failed ? `（${failed}页暂时未加载）` : ""}`, vod_play_from: parts.length ? "蜻蜓FM" : "", vod_play_url: parts.join("#") };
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
      if (!/^\d+$/.test(payload.channel || "") || !/^\d+$/.test(payload.program || "")) return { parse: 0, url: "", msg: "播放条目无效" };
      const url = audioUrl(await get(`${MOBILE}/vchannels/${payload.channel}/programs/${payload.program}`, false));
      return { parse: 0, url, header: headers, ...url ? {} : { msg: "该节目暂无可访问音频，付费节目以平台授权为准" } };
    }
  };
  return { meta: { key: "qingting", name: "蜻蜓FM", type: 3, searchable: 1 }, api: async (fastify) => {
    for (const [name, handler] of Object.entries(handlers)) fastify.post("/" + name, async (request) => {
      try {
        return await handler(request);
      } catch (error) {
        ctx.logger?.warn?.(`蜻蜓FM ${name} 请求失败：${error.code || "UPSTREAM_ERROR"}`);
        return name === "play" ? { parse: 0, url: "", msg: "音频链接暂时不可用" } : { page: pageOf(request.body), pagecount: pageOf(request.body), list: [], msg: "上游暂时不可用" };
      }
    });
  } };
}
export {
  audioUrl,
  channelId,
  configSchema,
  createSpider,
  parseStores
};
