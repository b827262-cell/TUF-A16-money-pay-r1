import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root, server: { middlewareMode: true }, logLevel: "silent" });
after(() => vite.close());
const { RESEARCH_SYMBOLS, WATCHLIST_LIMIT, searchResearchInstruments, normalizeResearchWatchlist, readResearchQuotes, compareResearchChanges } = await vite.ssrLoadModule("/lib/research-market.ts");

const row = (symbol, fields = {}) => ({ symbol, trade_date: "2026-11-27", price: 10, change_pct: -1.5, source: "SYNTH", source_url: "https://example.invalid/close", timeZone: "Asia/Taipei", ...fields });

test("search includes the supported index and VIX catalogue and matches aliases", () => {
  assert.deepEqual(searchResearchInstruments("").map(({ symbol }) => symbol), RESEARCH_SYMBOLS);
  assert.deepEqual(searchResearchInstruments("  ＮＡＳＤＡＱ　美國").map(({ symbol }) => symbol), ["IXIC"]);
  assert.deepEqual(searchResearchInstruments("恆生").map(({ symbol }) => symbol), ["HSI"]);
  assert.deepEqual(searchResearchInstruments("unknown"), []);
});

test("watchlists preserve order, ignore invalid codes, and cap size", () => {
  assert.deepEqual(normalizeResearchWatchlist([" vix ", "TAIEX", "VIX", "constructor", "__proto__", null]), ["VIX", "TAIEX"]);
  assert.equal(normalizeResearchWatchlist(RESEARCH_SYMBOLS).length, WATCHLIST_LIMIT);
  assert.deepEqual(normalizeResearchWatchlist("VIX"), []);
});

test("reads the latest vetted row per symbol and preserves dates and missing values", () => {
  const quotes = readResearchQuotes({
    indices: { rows: [row("TAIEX", { trade_date: "2026-11-26" }), row("TAIEX", { price: 0, change_pct: null }), row("SPX", { trade_date: "2026-02-30" })] },
    vix: { rows: [row("VIX", { timeZone: "America/New_York", source_url: "javascript:alert(0)" }), row("constructor")] },
  });
  assert.equal(quotes.TAIEX.tradeDate, "2026-11-27");
  assert.equal(quotes.TAIEX.price, 0);
  assert.equal(quotes.TAIEX.changePct, null);
  assert.equal(quotes.TAIEX.sourceUrl, "https://example.invalid/close");
  assert.equal(quotes.VIX.timeZone, "America/New_York");
  assert.equal(quotes.VIX.sourceUrl, null);
  assert.deepEqual(Object.keys(quotes), ["TAIEX", "VIX"]);
});

test("only compares change percentages for two distinct symbols on the same trading date", () => {
  const { TAIEX, VIX, SPX, DJI } = readResearchQuotes({ indices: { rows: [row("TAIEX", { change_pct: 2 }), row("SPX", { trade_date: "2026-11-26" }), row("DJI", { change_pct: null })] }, vix: { rows: [row("VIX")] } });
  assert.deepEqual(compareResearchChanges(TAIEX, VIX), { ok: true, date: "2026-11-27", differencePctPoints: 3.5 });
  for (const invalid of [undefined, TAIEX, SPX, DJI]) assert.equal(compareResearchChanges(TAIEX, invalid).ok, false);
});
