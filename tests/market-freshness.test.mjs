import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

// route.ts 會 import cloudflare:workers；測試以空 env 取代，不連任何正式資源。
const stubWorkers = {
  name: "stub-cloudflare-workers",
  enforce: "pre",
  resolveId(id) {
    return id === "cloudflare:workers" ? "\0cloudflare-workers" : null;
  },
  load(id) {
    return id === "\0cloudflare-workers" ? "export const env = {};" : null;
  },
};

const vite = await createServer({
  appType: "custom",
  configFile: false,
  root,
  resolve: { alias: { "@": root } },
  plugins: [stubWorkers],
  server: { middlewareMode: true },
  logLevel: "silent",
});
after(() => vite.close());

const F = await vite.ssrLoadModule("/lib/market-freshness.ts");
const { handleMcp } = await vite.ssrLoadModule("/lib/site-mcp.ts");
const { buildMarketOverview } = await vite.ssrLoadModule("/app/api/market/overview/route.ts");

const iso = (value) => (value ? value.toISOString() : null);

test("保留期常數為 7 天，毫秒換算一致", () => {
  assert.equal(F.MARKET_RETENTION_DAYS, 7);
  assert.equal(F.MARKET_RETENTION_MS, 7 * 24 * 60 * 60 * 1000);
  assert.equal(F.MARKET_RETENTION_MS, 604_800_000);
});

test("時區換算：台北 13:30 收盤對應 05:30Z", () => {
  assert.equal(iso(F.marketCloseUtc("taiwan", "2026-11-27")), "2026-11-27T05:30:00.000Z");
  assert.equal(iso(F.zonedToUtc("Asia/Taipei", "2026-11-27", 13 * 60 + 30)), "2026-11-27T05:30:00.000Z");
  assert.equal(F.marketCloseUtc("unknown_market", "2026-11-27"), null);
  assert.equal(F.marketCloseUtc("taiwan", "2026-02-30"), null);
});

test("日光節約：美股 3/6 為 EST(21:00Z)、3/9 為 EDT(20:00Z)", () => {
  assert.equal(iso(F.marketCloseUtc("usa", "2026-03-06")), "2026-03-06T21:00:00.000Z");
  assert.equal(iso(F.marketCloseUtc("usa", "2026-03-09")), "2026-03-09T20:00:00.000Z");
});

test("同一瞬間以不同時區表示，判定結果相同", () => {
  const now = new Date("2026-11-30T08:00:00.000Z");
  const inputs = ["2026-11-27T13:30:00+08:00", "2026-11-27T05:30:00Z", "2026-11-27T00:30:00-05:00"];
  const results = inputs.map((quoteTime) => F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime, now }));
  for (const result of results) {
    assert.equal(result.trustedInstant, "2026-11-27T05:30:00.000Z");
    assert.equal(result.state, results[0].state);
    assert.equal(result.ageHours, results[0].ageHours);
  }
});

test("邊界：剛好 168 小時仍在保留期（保留，不剔除）", () => {
  const now = new Date("2026-12-04T05:30:00.000Z");
  const result = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: "2026-11-27T13:30:00+08:00", now });
  assert.equal(result.ageHours, 168);
  assert.notEqual(result.state, "expired");
  assert.equal(result.retentionDeadline, "2026-12-04T05:30:00.000Z");
  // 假日表未建置 → 不宣稱逾期，只標無法判定。
  assert.equal(result.state, "unknown");
  assert.match(result.reason, /國定假日日曆/);
});

test("邊界：168 小時多 1 毫秒即超期", () => {
  const now = new Date("2026-12-04T05:30:00.000Z");
  const result = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: "2026-11-27T13:29:59.999+08:00", now });
  assert.equal(result.state, "expired");
  assert.match(result.reason, /7 天保留期/);
});

test("無效行情時間或無效交易日 → unknown，不假裝新鮮", () => {
  const now = new Date("2026-11-30T08:00:00.000Z");
  const badTime = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: null, quoteTime: "2026-11-27T13:30:00+99:00", now });
  assert.equal(badTime.state, "unknown");
  assert.equal(badTime.trustedInstant, null);
  assert.match(badTime.reason, /沒有可信行情時間/);

  const badDate = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-02-30", quoteTime: null, now });
  assert.equal(badDate.state, "unknown");
  assert.match(badDate.reason, /沒有可信行情時間/);

  const noTime = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: null, quoteTime: null, now });
  assert.equal(noTime.state, "unknown");
});

test("缺來源日曆的市場一律 unknown，並標 calendar=none", () => {
  const result = F.assessQuoteFreshness({ market: "atlantis", session: "close", tradeDate: "2026-11-27", quoteTime: null, now: new Date("2026-11-30T08:00:00.000Z") });
  assert.equal(result.state, "unknown");
  assert.equal(result.calendar, "none");
  assert.match(result.reason, /來源日曆/);
});

test("未來時間：超過 5 分鐘容差 → unknown；容差內仍照常判定", () => {
  const now = new Date("2026-11-27T05:30:00.000Z");
  const farFuture = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: "2026-11-27T14:30:00+08:00", now });
  assert.equal(farFuture.state, "unknown");
  assert.match(farFuture.reason, /晚於目前時鐘/);

  const nearFuture = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: "2026-11-27T13:31:00+08:00", now });
  assert.equal(nearFuture.state, "fresh");
  assert.equal(nearFuture.ageHours, -0.02);
});

test("週末不交易，下一個應更新時點跳過週末", () => {
  assert.equal(F.isTradingDay("taiwan", "2026-11-27"), true);
  assert.equal(F.isTradingDay("taiwan", "2026-11-28"), false);
  assert.equal(F.isTradingDay("taiwan", "2026-11-29"), false);
  assert.equal(iso(F.nextExpectedUpdateUtc("taiwan", "2026-11-27")), "2026-11-30T07:30:00.000Z");
  assert.equal(iso(F.nextExpectedUpdateUtc("taiwan", "2026-11-30")), "2026-12-01T07:30:00.000Z");
  assert.equal(F.nextExpectedUpdateUtc("unknown_market", "2026-11-27"), null);
});

test("國定假日未收錄時只標 weekend_only，不宣稱已涵蓋假日", () => {
  // 2026-11-26 為美國感恩節，但日曆未收錄 → 仍視為交易日；覆蓋率必須誠實標示。
  const result = F.assessQuoteFreshness({ market: "usa", session: "close", tradeDate: "2026-11-26", quoteTime: null, now: new Date("2026-11-27T00:00:00.000Z") });
  assert.equal(result.calendar, "weekend_only");
  assert.equal(F.isTradingDay("usa", "2026-11-26"), true);
  for (const market of Object.keys(F.MARKET_CALENDARS)) {
    assert.equal(F.MARKET_CALENDARS[market].holidays.size, 0, `${market} 假日表尚未建置`);
  }
});

test("假日表未建置：過了預期更新時點只回 unknown，不宣稱 stale", () => {
  const base = { market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: null };
  const before = F.assessQuoteFreshness({ ...base, now: new Date("2026-11-30T00:00:00.000Z") });
  assert.equal(before.state, "fresh");
  assert.equal(before.nextExpectedUpdate, "2026-11-30T07:30:00.000Z");

  const after = F.assessQuoteFreshness({ ...base, now: new Date("2026-11-30T08:00:00.000Z") });
  assert.equal(after.state, "unknown");
  assert.equal(after.kind, "historical");
  assert.match(after.reason, /缺國定假日日曆/);
});

test("有已驗證假日表：過了預期更新時點才標 stale", () => {
  const calendar = F.calendarWithHolidays("taiwan", ["2026-12-25"]);
  assert.ok(calendar);
  const result = F.assessQuoteFreshness({
    market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: null,
    now: new Date("2026-11-30T08:00:00.000Z"), calendar,
  });
  assert.equal(result.calendar, "weekend_and_holidays");
  assert.equal(result.state, "stale");
  assert.match(result.reason, /過期資料/);
});

test("QA 案例：美股感恩節 2026-11-26 不得被當成交易日而提早標逾期", () => {
  // 11-25 收盤 → 未建置假日表時 nextExpected 會落在 11-26 23:00Z（休市日）。
  const base = { market: "usa", session: "close", tradeDate: "2026-11-25", quoteTime: null };
  const premature = F.assessQuoteFreshness({ ...base, now: new Date("2026-11-26T23:30:00.000Z") });
  assert.equal(premature.state, "unknown");
  assert.match(premature.reason, /缺國定假日日曆/);

  // 建入已驗證假日後，下一個應更新時點跳到 11-27（週五），同一時刻仍為 fresh。
  const calendar = F.calendarWithHolidays("usa", ["2026-11-26"]);
  assert.ok(calendar);
  assert.equal(F.isTradingDay("usa", "2026-11-26", calendar), false);
  assert.equal(iso(F.nextExpectedUpdateUtc("usa", "2026-11-25", calendar)), "2026-11-27T23:00:00.000Z");
  const fixed = F.assessQuoteFreshness({ ...base, now: new Date("2026-11-26T23:30:00.000Z"), calendar });
  assert.equal(fixed.state, "fresh");
});

test("calendarWithHolidays 拒絕未知市場與無效日期，且不改動全域註冊表", () => {
  assert.equal(F.calendarWithHolidays("atlantis", ["2026-11-26"]), null);
  assert.equal(F.calendarWithHolidays("usa", []), null);
  assert.equal(F.calendarWithHolidays("usa", ["2026-02-30"]), null);
  F.calendarWithHolidays("usa", ["2026-11-26"]);
  assert.equal(F.MARKET_CALENDARS.usa.holidays.size, 0);
});

test("四種行情類型：即時／延遲／收盤／歷史可區分", () => {
  const now = new Date("2026-11-30T08:00:00.000Z");
  const realtime = F.assessQuoteFreshness({ market: "taiwan", session: "intraday", tradeDate: "2026-11-30", quoteTime: "2026-11-30T15:55:00+08:00", now });
  const delayed = F.assessQuoteFreshness({ market: "taiwan", session: "intraday", tradeDate: "2026-11-30", quoteTime: "2026-11-30T14:00:00+08:00", now });
  const close = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-30", quoteTime: null, now });
  const historical = F.assessQuoteFreshness({ market: "taiwan", session: "close", tradeDate: "2026-11-27", quoteTime: null, now });
  assert.equal(realtime.kind, "realtime");
  assert.equal(delayed.kind, "delayed");
  assert.equal(close.kind, "close");
  assert.equal(historical.kind, "historical");
  assert.equal(realtime.state, "fresh");
  assert.equal(delayed.state, "fresh");
});

test("區塊層級取最差狀態：expired > stale > unknown > fresh", () => {
  const make = (state) => ({ state, kind: "close", ageHours: 0, trustedInstant: null, retentionDeadline: null, nextExpectedUpdate: null, calendar: "weekend_only" });
  assert.equal(F.summarizeFreshness([]), null);
  assert.equal(F.summarizeFreshness([make("fresh"), make("unknown")]), "unknown");
  assert.equal(F.summarizeFreshness([make("stale"), make("unknown")]), "stale");
  assert.equal(F.summarizeFreshness([make("expired"), make("stale")]), "expired");
});

// ---- 網站與 MCP 同源同狀態 ----

const quoteRow = (over = {}) => ({
  trade_date: "2026-11-27",
  source: "SYNTH",
  source_url: "https://example.invalid/q",
  source_version: "synth-v1",
  fetched_at: "2026-11-27T09:00:00.000+00:00",
  verification_status: "verified",
  dataset: "market_quotes",
  symbol: "TAIEX",
  scope: "synth_index_close",
  session: "close",
  price: 100,
  change_pct: 0.5,
  quote_time: null,
  ...over,
});

const bucketOf = (rows) => ({
  get: async (key) => (key === "v17/market_quotes.json" ? { text: async () => JSON.stringify({ rows }) } : null),
});

const db = { prepare() { throw new Error("行情工具不得查詢持倉 DB"); } };

const mcpCall = async (name, args, bucket, now) => {
  const response = await handleMcp(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    db,
    bucket,
    { now },
  );
  assert.equal(response.status, 200);
  const result = (await response.json()).result;
  assert.ok(!result.isError, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
};

test("同一快照：網站與 MCP 對未過預期更新的行情同標 fresh", async () => {
  const now = new Date("2026-11-27T06:00:00.000Z");
  const bucket = bucketOf([quoteRow()]);

  const mcp = await mcpCall("get_market_indices", { from: "2026-11-27", to: "2026-11-27" }, bucket, now);
  const site = await buildMarketOverview("2026-11-27", bucket, now);

  assert.equal(mcp.freshness, "fresh");
  assert.equal(mcp.retentionDays, 7);
  assert.equal(mcp.count, 1);
  assert.equal(site.indices.freshness, "fresh");
  assert.equal(site.indices.retentionDays, 7);
  assert.equal(site.indices.rows.length, 1);
});

test("同一快照：7 天內但已過預期更新、假日表未建置 → 網站與 MCP 同標 unknown", async () => {
  const now = new Date("2026-12-04T05:30:00.000Z"); // 剛好 168 小時
  const bucket = bucketOf([quoteRow()]);

  const mcp = await mcpCall("get_market_indices", { from: "2026-11-27", to: "2026-11-27" }, bucket, now);
  const site = await buildMarketOverview("2026-11-27", bucket, now);

  assert.equal(mcp.freshness, "unknown");
  assert.equal(mcp.status, "partial"); // 只給 TAIEX，其餘指數列 missing
  assert.equal(mcp.count, 1);
  assert.equal(site.indices.freshness, "unknown");
  assert.equal(site.indices.status, "partial");
  assert.equal(site.indices.rows.length, 1);
});

test("同一快照：全部超期時網站與 MCP 皆 unavailable，不以舊值回填", async () => {
  const now = new Date("2026-12-04T05:30:00.001Z");
  const bucket = bucketOf([quoteRow()]);

  const mcp = await mcpCall("get_market_indices", { from: "2026-11-27", to: "2026-11-27" }, bucket, now);
  const site = await buildMarketOverview("2026-11-27", bucket, now);

  assert.equal(mcp.status, "unavailable");
  assert.equal(mcp.freshness, "expired");
  assert.equal(mcp.count, 0);
  assert.equal(mcp.expiredRows, 1);
  assert.match(mcp.reason, /7 天保留期/);

  assert.equal(site.indices.status, "unavailable");
  assert.equal(site.indices.freshness, "expired");
  assert.equal(site.indices.rows.length, 0);
  assert.equal(site.indices.expiredRows, 1);
});

test("超期列剔除後仍保留新鮮列，並轉 partial", async () => {
  const now = new Date("2026-12-04T05:30:00.000Z");
  const bucket = bucketOf([
    quoteRow({ trade_date: "2026-11-20" }), // 14 天前 → 超期
    quoteRow({ trade_date: "2026-12-03", price: 101 }), // 1 天前 → 新鮮
  ]);

  const mcp = await mcpCall("get_market_indices", { from: "2026-11-20", to: "2026-12-03" }, bucket, now);
  assert.equal(mcp.status, "partial");
  assert.equal(mcp.count, 1);
  assert.equal(mcp.expiredRows, 1);
  assert.equal(mcp.rows[0].trade_date, "2026-12-03");
  assert.equal(mcp.freshness, "fresh");
});

// ---- 寫入端 TTL 契約（t1v：R2 market/shortterm/ + payload expires_at）----

test("寫入端 expires_at 與判定端 retentionDeadline 為同一值（quote_time 版）", () => {
  const input = { market: "taiwan", tradeDate: "2026-11-27", quoteTime: "2026-11-27T13:30:00+08:00" };
  const expiresAt = F.shorttermExpiresAt(input);
  assert.equal(expiresAt, "2026-12-04T05:30:00.000Z");
  const judged = F.assessQuoteFreshness({ ...input, session: "close", now: new Date("2026-11-27T06:00:00.000Z") });
  assert.equal(judged.retentionDeadline, expiresAt);
  assert.equal(F.trustedQuoteInstant(input).toISOString(), "2026-11-27T05:30:00.000Z");
});

test("寫入端 expires_at 對無 quote_time 的收盤列改用 trade_date＋市場收盤，不用 fetched_at", () => {
  // TWSE／VIX 這類 close 列 quote_time 為 null；若改用 fetched_at 會與服務端判準分歧。
  const taiwan = F.shorttermExpiresAt({ market: "taiwan", tradeDate: "2026-11-27", quoteTime: null });
  assert.equal(taiwan, "2026-12-04T05:30:00.000Z");
  const usa = F.shorttermExpiresAt({ market: "usa", tradeDate: "2026-11-27", quoteTime: null });
  assert.equal(usa, "2026-12-04T21:00:00.000Z");
  assert.equal(F.shorttermExpiresAt({ market: "taiwan", tradeDate: null, quoteTime: null }), null);
  assert.equal(F.shorttermExpiresAt({ market: "taiwan", tradeDate: "2026-02-30", quoteTime: null }), null);
});

test("邊界方向（RC2 凍結政策）：now == expires_at 仍保留，僅 >168h 才超期", () => {
  // expires_at 是「最後仍保留的瞬間」，因此清理端必須用嚴格 `<`（now > expires_at 才刪），
  // 用 `<=` 會在邊界瞬間刪掉仍應保留的物件，違反「剛好 168 小時仍保留」。
  const input = { market: "taiwan", tradeDate: "2026-11-27", quoteTime: null };
  const expiresAt = F.shorttermExpiresAt(input);
  const at = new Date(expiresAt);
  const result = F.assessQuoteFreshness({ ...input, session: "close", now: at });
  assert.equal(result.ageHours, 168);
  assert.notEqual(result.state, "expired");
  const after = F.assessQuoteFreshness({ ...input, session: "close", now: new Date(at.getTime() + 1) });
  assert.equal(after.state, "expired");
});
