import axios from "axios";
var USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
var CLASSES = [
  { type_id: "all", type_name: "全部直播" },
  { type_id: "football", type_name: "足球" },
  { type_id: "basketball", type_name: "篮球" },
  { type_id: "hot", type_name: "热门赛事" }
];
var configSchema = {
  baseUrl: { label: "站点地址", type: "text", default: "https://www.9580.cc" }
};
var cleanName = (value) => String(value || "").replace(/[$#]/g, " ").trim();
var matchId = (value) => String(value || "").replace(/^wy_/, "");
var pageNumber = (value) => Math.max(1, Number.parseInt(value, 10) || 1);
var mediaUrl = (value) => {
  try {
    const url = new URL(String(value || ""));
    return /^https?:$/.test(url.protocol) && /\.(?:m3u8|mp4|flv)$/i.test(url.pathname) ? url.href : "";
  } catch {
    return "";
  }
};
function parsePage(html) {
  const marker = /window\.PAGE\s*=\s*/.exec(String(html || ""));
  if (!marker) return null;
  const text = String(html).slice(marker.index + marker[0].length);
  if (text[0] !== "{") return null;
  let depth = 0, quoted = false, escaped = false;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      if (--depth === 0) {
        try {
          const page = JSON.parse(text.slice(0, index + 1));
          return Array.isArray(page?.data?.matches) ? page : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
function filterMatches(page, category = "all") {
  const matches = Array.isArray(page?.data?.matches) ? page.data.matches : [];
  if (category === "football" || category === "basketball") return matches.filter((item) => item.sport === category);
  if (category === "hot") return matches.filter((item) => (Array.isArray(page.hot) ? page.hot : []).some((value) => {
    const [sport, league] = String(value).split("|");
    return item.sport === sport && league && String(item.league || "").toLowerCase().includes(league.toLowerCase());
  }));
  return category === "all" ? matches : [];
}
function matchStatus(item) {
  if (item.statusText) return item.statusText;
  const beijing = (value) => Date.parse(String(value || "").replace(" ", "T") + "+08:00");
  const now = Date.now(), start = beijing(item.start), end = beijing(item.end);
  if (now < start) return "未开赛";
  if (now >= end) return "已结束";
  return now >= start && now < end ? "进行中" : "";
}
function matchCard(item) {
  return {
    vod_id: matchId(item.id),
    vod_name: `${item.home || ""} vs ${item.away || ""}`,
    vod_pic: String(item.homeLogo || item.home_logo || ""),
    vod_remarks: [matchStatus(item), item.score, item.league, item.start].filter(Boolean).join(" · "),
    style: { type: "rect", ratio: 1.78 }
  };
}
function encodePlayId(url) {
  return Buffer.from(JSON.stringify({ url }), "utf8").toString("base64url");
}
function decodePlayId(id) {
  try {
    return mediaUrl(JSON.parse(Buffer.from(String(id || ""), "base64url").toString("utf8")).url);
  } catch {
    return "";
  }
}
function matchDetail(item) {
  const lines = [];
  for (const line of Array.isArray(item.lines) ? item.lines : []) {
    const url = mediaUrl(line?.url);
    if (!url) continue;
    lines.push({ name: cleanName(line.name) || "线路" + (lines.length + 1), url });
  }
  const preferred = (line) => new URL(line.url).hostname === "pul-tenm.gkykp.com";
  lines.sort((a, b) => Number(preferred(b)) - Number(preferred(a)));
  return {
    ...matchCard(item),
    vod_content: [`联赛：${item.league || ""}`, `开赛：${item.start || ""}`, `对阵：${item.home || ""} vs ${item.away || ""}`].join("\n"),
    vod_play_from: lines.map((line) => line.name).join("$$$"),
    vod_play_url: lines.map((line) => "直播间$" + encodePlayId(line.url)).join("$$$")
  };
}
function createSpider(ctx = {}) {
  const http = ctx.http?.axios || axios;
  const configured = new URL(String(ctx.config?.baseUrl || "https://www.9580.cc").trim());
  if (!/^https?:$/.test(configured.protocol) || configured.username || configured.password) throw new Error("9580站点地址无效");
  const host = configured.origin;
  const header = { "User-Agent": USER_AGENT, Referer: `${host}/` };
  let cachedPage, cachedAt = 0, pending;
  async function getPage() {
    if (cachedPage && Date.now() - cachedAt < 60 * 1e3) return cachedPage;
    if (!pending) pending = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await http.get(`${host}/`, {
            headers: header,
            timeout: 9e3,
            responseType: "text",
            transformResponse: [(value) => value],
            maxContentLength: 3 * 1024 * 1024
          });
          const page = parsePage(response.data);
          if (!page) throw new Error("invalid response");
          cachedPage = page;
          cachedAt = Date.now();
          return page;
        } catch (error) {
          if (attempt === 1 || error.response?.status && error.response.status < 500) {
            throw Object.assign(new Error("9580赛事数据暂不可用"), { statusCode: 502 });
          }
        }
      }
    })().finally(() => {
      pending = void 0;
    });
    return pending;
  }
  return {
    meta: { key: "sports9580", name: "9580看球", type: 3 },
    api: async (fastify) => {
      fastify.post("/init", async () => {
        cachedPage = void 0;
        cachedAt = 0;
        return {};
      });
      fastify.post("/home", async () => ({ class: CLASSES, filters: {}, list: (await getPage()).data.matches.map(matchCard) }));
      fastify.post("/category", async (request) => {
        const page = pageNumber(request.body?.page);
        const matches = filterMatches(await getPage(), String(request.body?.id || "all"));
        return { page, pagecount: 1, limit: matches.length || 20, total: matches.length, list: page === 1 ? matches.map(matchCard) : [] };
      });
      fastify.post("/detail", async (request) => {
        const id = matchId(Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id);
        if (!id) return { list: [] };
        const item = (await getPage()).data.matches.find((item2) => matchId(item2.id) === id);
        return { list: item ? [matchDetail(item)] : [] };
      });
      fastify.post("/search", async (request) => {
        const page = pageNumber(request.body?.page), keyword = String(request.body?.wd || "").trim().toLowerCase();
        const matches = keyword ? (await getPage()).data.matches.filter((item) => `${item.home || ""} ${item.away || ""} ${item.league || ""}`.toLowerCase().includes(keyword)) : [];
        return { page, pagecount: 1, limit: matches.length || 20, total: matches.length, list: page === 1 ? matches.map(matchCard) : [] };
      });
      fastify.post("/play", async (request) => {
        const url = decodePlayId(request.body?.id);
        return { parse: 0, url, header, ...url.includes(".m3u8") ? { format: "hls" } : {}, extra: { nodanmu: true } };
      });
    }
  };
}
var sports9580_default = createSpider;
export {
  configSchema,
  createSpider,
  decodePlayId,
  sports9580_default as default,
  encodePlayId,
  filterMatches,
  matchCard,
  matchDetail,
  parsePage
};
