import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const runtimeStub = "\0market-technicals-cloudflare";
const vite = await createServer({
  appType: "custom", configFile: false, root, server: { middlewareMode: true }, logLevel: "silent", resolve: { alias: { "@": root } },
  plugins: [{ name: "market-technicals-test", resolveId: (id) => id === "cloudflare:workers" ? runtimeStub : null, load: (id) => id === runtimeStub ? "export const env = {};" : null }],
});
after(() => vite.close());
const { closeTechnicals, institutionalFiveDay, matchedTaiwanBasis } = await vite.ssrLoadModule("/lib/market-technicals.ts");
const { handleMarketAnalysis } = await vite.ssrLoadModule("/app/api/market/analysis/route.ts");

const quotes = (trade_date, price, extra = {}) => ({ dataset: "market_quotes", verification_status: "verified", source: "SYNTH", symbol: "TAIEX", scope: "test_index", session: "close", trade_date, price, change_pct: null, ...extra });
const date = (offset) => new Date(Date.UTC(2026, 7, 1 + offset)).toISOString().slice(0, 10);

test("RSI and MACD require enough closes and have documented linear-series results", () => {
  const rows = Array.from({ length: 36 }, (_, index) => quotes(date(index), 100 + index));
  assert.equal(closeTechnicals(rows.slice(0, 14), "TAIEX", "SYNTH", "test_index", date(40)).rsi14, null);
  assert.equal(closeTechnicals(rows.slice(0, 33), "TAIEX", "SYNTH", "test_index", date(40)).macd, null);
  const result = closeTechnicals(rows, "TAIEX", "SYNTH", "test_index", date(40));
  assert.equal(result.rsi14, 100);
  assert.deepEqual(result.macd, { line: 7, signal: 7, histogram: 0 });
  assert.equal(closeTechnicals(rows.map((row) => ({ ...row, price: 100 })), "TAIEX", "SYNTH", "test_index", date(40)).rsi14, 50);
});

test("drawdown respects three calendar months, historical cutoff and one source; conflicts are unavailable", () => {
  const rows = [quotes("2026-07-31", 500), quotes("2026-08-31", 100), quotes("2026-09-02", 80), quotes("2026-09-03", 1, { source: "Other" }), quotes("2026-12-01", 5)];
  const result = closeTechnicals(rows, "TAIEX", "SYNTH", "test_index", "2026-11-30");
  assert.equal(result.from, "2026-08-30");
  assert.ok(Math.abs(result.drawdown.percentage - 20) < 1e-10);
  assert.equal(result.drawdown.peakDate, "2026-08-31");
  assert.equal(result.drawdown.troughDate, "2026-09-02");
  assert.equal(closeTechnicals([...rows, quotes("2026-09-02", 50)], "TAIEX", "SYNTH", "test_index", "2026-11-30").drawdown, null);
});

test("basis requires the same instant and session and five-day flows preserve scope and complete published dates", () => {
  const spot = quotes("2026-11-27", 100, { session: "intraday", quote_time: "2026-11-27T10:00:00+08:00" });
  const future = { ...spot, symbol: "TX_FRONT", source: "Futures source", price: 112, quote_time: "2026-11-27T02:00:00Z" };
  assert.equal(matchedTaiwanBasis([spot, future], null).points, 12);
  assert.equal(matchedTaiwanBasis([spot, { ...future, session: "close" }], null), null);
  assert.equal(matchedTaiwanBasis([spot, { ...future, quote_time: "2026-11-27T02:01:00Z" }], null), null);
  assert.equal(matchedTaiwanBasis([{ ...spot, session: "night" }, { ...future, session: "night" }], null), null);
  assert.equal(matchedTaiwanBasis([spot, future], "2026-11-26"), null);
  const foreign = { investor_type: "foreign", source: "SYNTH", scope: "regular" };
  const rows = Array.from({ length: 6 }, (_, index) => ({ ...foreign, trade_date: date(index), net_twd: index + 1 }));
  assert.equal(institutionalFiveDay(rows, foreign, null).netTwd, 20);
  assert.equal(institutionalFiveDay([...rows.slice(0, 5), { ...rows[5], investor_type: "trust" }], foreign, null).netTwd, null);
  assert.equal(institutionalFiveDay([...rows, { ...rows[5], net_twd: 300 }], foreign, null).netTwd, null);
});

test("market endpoint reports historical, close, delayed and only fresh verified real-time source observations", async () => {
  const close = quotes("2026-11-27", 100);
  const intraday = { ...close, symbol: "TAIEX", session: "intraday", quote_time: "2026-11-27T02:00:00Z" };
  async function query(row, suffix, time) {
    const bucket = { get: async (key) => key.endsWith("market_quotes.json") ? { text: async () => JSON.stringify({ rows: [close, ...(row ? [row] : [])] }) } : null };
    const response = await handleMarketAnalysis(new Request(`http://localhost/api/market/analysis${suffix}`), bucket, Date.parse(time));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return response.json();
  }
  const delayed = { ...intraday, quote_delivery: "delayed", delay_minutes: 15 };
  assert.equal((await query(delayed, "", "2026-11-27T02:15:00Z")).intraday.mode, "delayed");
  assert.equal((await query(delayed, "?date=2026-11-27", "2026-11-27T02:15:00Z")).intraday.mode, "historical");
  const live = { ...intraday, quote_delivery: "real_time" };
  assert.equal((await query(live, "", "2026-11-27T02:00:15Z")).intraday.mode, "real_time");
  assert.equal((await query(live, "", "2026-11-27T02:02:00Z")).intraday.mode, "snapshot");
  assert.equal((await query(null, "", "2026-11-27T02:15:00Z")).close.mode, "close");
  assert.equal((await query(null, "?date=2026-11-26", "2026-11-27T02:15:00Z")).close, null);
  const expired = await query(live, "", "2026-12-05T07:00:00Z");
  assert.equal(expired.quoteStatus, "unavailable");
  assert.equal(expired.close, null);
  assert.equal(expired.intraday, null);
  assert.equal((await query(null, "?date=2026-11-27", "2026-12-05T07:00:00Z")).close.mode, "historical");
  assert.equal((await handleMarketAnalysis(new Request("http://localhost/?symbol=constructor"))).status, 400);
});
