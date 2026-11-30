import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root, resolve: { alias: { "@": root } }, server: { middlewareMode: true }, logLevel: "silent" });
after(() => vite.close());

const { handleMcp } = await vite.ssrLoadModule("/lib/site-mcp.ts");
const { readSnapshot, SNAPSHOT_KEYS } = await vite.ssrLoadModule("/lib/market-readonly.ts");

// 合成觀測：形狀比照採集器輸出，數值皆為測試用，不代表任何真實行情。
const quote = (over = {}) => ({
  trade_date: "2026-11-27", source: "SYNTH", source_url: "https://example.invalid/q", source_version: "synth-v1",
  fetched_at: "2026-11-27T09:00:00.000+00:00", verification_status: "verified", dataset: "market_quotes",
  symbol: "TAIEX", scope: "synth_index_close", session: "close", price: 100, change_pct: 0.5, quote_time: null, ...over,
});
const flow = (over = {}) => ({
  trade_date: "2026-11-27", source: "SYNTH", source_url: "https://example.invalid/f", source_version: "synth-v1",
  fetched_at: "2026-11-27T09:00:00.000+00:00", verification_status: "verified", dataset: "institutional_cash_flows",
  scope: "synth_bfi82u_block_fx", investor_type: "foreign", buy_twd: 1000, sell_twd: 400, net_twd: 600, ...over,
});
const future = (over = {}) => ({
  trade_date: "2026-11-27", source: "SYNTH", source_url: "https://example.invalid/x", source_version: "synth-v1",
  fetched_at: "2026-11-27T09:00:00.000+00:00", verification_status: "verified", dataset: "institutional_futures",
  scope: "all_contract_months", product_code: "TX", investor_type: "foreign", long_oi: 1000, short_oi: 5000, net_oi: -4000, ...over,
});

const files = {
  "v17/market_quotes.json": {
    rows: [
      quote({ trade_date: "2026-11-26", price: 990, change_pct: 0.1 }),
      quote({ trade_date: "2026-11-27", price: 1000, change_pct: 1.01 }),
      quote({ symbol: "SPX", scope: "synth_sp_close", price: 5000, change_pct: -0.25 }),
      quote({ symbol: "VIX", scope: "synth_vix_close", price: 20.5, change_pct: 2.5 }),
      quote({ symbol: "VIX", scope: "synth_vix_intraday", session: "intraday", price: 21.25, change_pct: 3.75 }),
      quote({ symbol: "TAVIX", scope: "synth_tvix_close", price: 25.75, change_pct: -1.5, quote_time: "2026-11-27T13:45:00+08:00" }),
      quote({ symbol: "N225", source: "", price: 30000 }),
    ],
  },
  "v17/institutional_cash_flows.json": {
    rows: [
      flow(),
      flow({ investor_type: "trust", buy_twd: 300, sell_twd: 500, net_twd: -200 }),
      flow({ investor_type: "dealer_self", buy_twd: 90, sell_twd: 40, net_twd: 50 }),
      flow({ investor_type: "total", buy_twd: 1390, sell_twd: 940, net_twd: 450 }),
      flow({ investor_type: "foreign", trade_date: "2026-11-26", buy_twd: 10, sell_twd: 5, net_twd: 99 }),
    ],
  },
  "v17/institutional_futures.json": {
    rows: [
      future(),
      future({ investor_type: "trust", long_oi: 200, short_oi: 100, net_oi: 100 }),
      future({ product_code: "MX", long_oi: 10, short_oi: 30, net_oi: -20 }),
      future({ investor_type: "dealer", long_oi: 10, short_oi: 30, net_oi: -19 }),
    ],
  },
};

const bucketOf = (store = files, calls = []) => ({
  get: async (key) => {
    calls.push(key);
    if (!(key in store)) return null;
    const value = store[key];
    return { text: async () => (typeof value === "string" ? value : JSON.stringify(value)) };
  },
});

const db = { prepare() { throw new Error("market tools must not query the portfolio DB"); } };

const rpc = async (method, params, ...rest) => {
  const bucket = rest.length > 0 ? rest[0] : bucketOf();
  const response = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), db, bucket);
  assert.equal(response.status, 200);
  return (await response.json()).result;
};
const call = async (name, args = {}, ...rest) => {
  const result = await rpc("tools/call", { name, arguments: args }, ...rest);
  assert.ok(!result.isError, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
};
const failure = async (name, args = {}) => {
  const result = await rpc("tools/call", { name, arguments: args });
  assert.equal(result.isError, true, "expected an error result");
  return JSON.parse(result.content[0].text).error;
};

test("tools/list 保留原五工具並新增四個唯讀市場工具", async () => {
  const { tools } = await rpc("tools/list");
  assert.equal(tools.length, 12, "P2 加入三個分析工具後總數 9→12");
  assert.deepEqual(tools.slice(0, 5).map((tool) => tool.name), ["get_portfolio_summary", "list_holdings", "get_asset_allocation", "list_snapshot_dates", "compare_snapshots"]);
  assert.deepEqual(tools.slice(5, 9).map((tool) => tool.name), ["get_market_indices", "get_institutional_flows", "get_futures_positions", "get_vix_indices"]);
  assert.deepEqual(tools.slice(9).map((tool) => tool.name), ["get_etf_exposure", "get_portfolio_risk", "get_macro_indicators"]);
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && tool.annotations.destructiveHint === false));
});

test("get_market_indices 只回六地白名單、附來源與時區、排除 VIX 與不合格列", async () => {
  const result = await call("get_market_indices");
  assert.equal(result.status, "partial", "未指定 symbol 且缺序列時必須標 partial");
  assert.deepEqual(result.missing, ["N225", "KOSPI", "SSE", "HSI", "IXIC", "DJI"]);
  assert.equal(result.unit, "index_points");
  assert.equal(result.count, 3);
  assert.equal(result.skipped, 1, "缺少 source 的 N225 不得被回傳");
  assert.deepEqual(result.rows.map((row) => row.symbol), ["SPX", "TAIEX", "TAIEX"], "日期新到舊、同日依代碼排序");
  assert.equal(result.asOf, "2026-11-27");
  for (const row of result.rows) {
    assert.equal(row.availability, "available");
    assert.equal(row.unit, "index_points");
    assert.equal(typeof row.source, "string");
    assert.ok(row.source.length > 0);
    assert.match(row.trade_date, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.equal(result.rows.find((row) => row.symbol === "TAIEX").timeZone, "Asia/Taipei");
  assert.equal(result.rows.find((row) => row.symbol === "SPX").timeZone, "America/New_York");
  assert.equal(result.rows.find((row) => row.symbol === "SPX").currency, "USD");
  assert.ok(!result.rows.some((row) => row.symbol === "VIX" || row.symbol === "TAVIX"));
});

test("get_market_indices 支援 symbol／from／to／session 篩選且參數錯誤回 isError", async () => {
  const bySymbol = await call("get_market_indices", { symbol: "TAIEX" });
  assert.equal(bySymbol.count, 2);
  assert.equal(bySymbol.status, "ok");
  assert.deepEqual(bySymbol.missing, []);
  const byDate = await call("get_market_indices", { from: "2026-11-27", to: "2026-11-27" });
  assert.equal(byDate.count, 2);
  assert.equal(byDate.rows[0].trade_date, "2026-11-27");
  const absent = await call("get_market_indices", { symbol: "HSI" });
  assert.equal(absent.status, "unavailable", "指定無資料序列仍須 unavailable");
  assert.match(await failure("get_market_indices", { symbol: "VIX" }), /symbol/);
  assert.match(await failure("get_market_indices", { session: "afterhours" }), /session/);
  assert.match(await failure("get_market_indices", { from: "2026-02-30" }), /from/);
  assert.match(await failure("get_market_indices", { from: "2026-11-27", to: "2026-11-01" }), /起始日期/);
  assert.match(await failure("get_market_indices", { unknown: 1 }), /未知參數/);
});

test("get_institutional_flows 保留 scope 與原始金額、不混投資人、不補零", async () => {
  const result = await call("get_institutional_flows");
  assert.equal(result.status, "ok");
  assert.equal(result.unit, "TWD");
  assert.equal(result.count, 4);
  assert.equal(result.skipped, 1, "net 與 buy-sell 不符的列必須剔除");
  for (const row of result.rows) {
    assert.equal(row.scope, "synth_bfi82u_block_fx");
    assert.equal(row.net_twd, row.buy_twd - row.sell_twd);
    assert.equal(row.unit, "TWD");
    assert.equal(row.timeZone, "Asia/Taipei");
  }
  const foreign = await call("get_institutional_flows", { investor_type: "foreign" });
  assert.equal(foreign.count, 1);
  assert.equal(foreign.rows[0].net_twd, 600);
  const empty = await call("get_institutional_flows", { from: "2030-01-01" });
  assert.equal(empty.status, "unavailable");
  assert.deepEqual(empty.rows, []);
  assert.match(await failure("get_institutional_flows", { investor_type: "bogus" }), /investor_type/);
});

test("get_futures_positions 預設只回外資 TX 全契約月、不混小台、淨額保留正負號", async () => {
  const result = await call("get_futures_positions");
  assert.equal(result.status, "ok");
  assert.equal(result.unit, "contracts");
  assert.equal(result.count, 1, "預設不得混入投信或自營商");
  assert.equal(result.skipped, 1, "net 與 long-short 不符的列必須剔除");
  assert.deepEqual(result.filters, { from: null, to: null, product_code: "TX", investor_type: "foreign", scope: "all_contract_months" });
  assert.ok(result.rows.every((row) => row.product_code === "TX" && row.scope === "all_contract_months" && row.investor_type === "foreign"));
  const foreign = result.rows[0];
  assert.equal(foreign.net_oi, -4000);
  assert.equal(foreign.net_position, "net_short");
  assert.equal(foreign.long_oi, 1000);
  assert.equal(foreign.short_oi, 5000);
  const trust = await call("get_futures_positions", { investor_type: "trust" });
  assert.equal(trust.count, 1);
  assert.equal(trust.rows[0].investor_type, "trust");
  assert.equal(trust.rows[0].net_oi, 100);
  const mx = await call("get_futures_positions", { product_code: "MX" });
  assert.equal(mx.count, 1);
  assert.equal(mx.rows[0].product_code, "MX");
  assert.match(await failure("get_futures_positions", { investor_type: "bogus" }), /investor_type/);
});

test("get_vix_indices 只回 close、台美分列、時區不同、缺一邊標 partial", async () => {
  const both = await call("get_vix_indices");
  assert.equal(both.status, "ok");
  assert.equal(both.count, 2);
  assert.deepEqual(both.missing, []);
  assert.ok(both.rows.every((row) => row.session === "close"), "盤中列不得混入");
  assert.deepEqual(both.rows.map((row) => row.symbol).sort(), ["TAVIX", "VIX"]);
  const us = await call("get_vix_indices", { market: "us" });
  assert.equal(us.count, 1);
  assert.equal(us.rows[0].symbol, "VIX");
  assert.equal(us.rows[0].timeZone, "America/New_York");
  assert.equal(us.rows[0].market, "us");
  const tw = await call("get_vix_indices", { market: "taiwan" });
  assert.equal(tw.rows[0].symbol, "TAVIX");
  assert.equal(tw.rows[0].timeZone, "Asia/Taipei");
  assert.equal(tw.rows[0].unit, "index_points");
  assert.equal(us.status, "ok");
  const onlyUs = await call("get_vix_indices", {}, bucketOf({ "v17/market_quotes.json": { rows: [quote({ symbol: "VIX", scope: "synth_vix_close" })] } }));
  assert.equal(onlyUs.status, "partial");
  assert.deepEqual(onlyUs.missing, ["taiwan"], "同次查詢缺少台 VIX 必須明示");
  assert.equal(onlyUs.count, 1);
  assert.match(await failure("get_vix_indices", { market: "japan" }), /market/);
});

test("readSnapshot 只讀白名單鍵，且不讓呼叫端指定路徑", async () => {
  const calls = [];
  const bucket = bucketOf(files, calls);
  const denied = await readSnapshot(bucket, "v17/../secret.json");
  assert.equal(denied.status, "unavailable");
  assert.match(denied.reason, /白名單/);
  assert.deepEqual(calls, [], "非白名單鍵不得觸碰 bucket");
  for (const key of ["toString", "constructor", "__proto__", "v17/market_quotes.json.bak"]) {
    const inherited = await readSnapshot(bucket, key);
    assert.equal(inherited.status, "unavailable", key);
    assert.match(inherited.reason, /白名單/, key);
  }
  assert.deepEqual(calls, [], "原型名稱也不得觸碰 bucket");
  assert.deepEqual([...SNAPSHOT_KEYS], ["v17/market_quotes.json", "v17/institutional_cash_flows.json", "v17/institutional_futures.json", "v17/etf_constituents.json", "v17/macro_observations.json", "v23/quarterly_earnings.json"]);
  const reserved = await readSnapshot(bucketOf({ "v17/etf_constituents.json": { rows: [{ trade_date: "2026-11-27", source: "SYNTH", verification_status: "verified", dataset: "etf_constituents" }] } }), "v17/etf_constituents.json");
  assert.equal(reserved.status, "ok");
  assert.equal(reserved.rows.length, 1);
});

test("缺件、壞 JSON、缺 rows、全列不合格都回 unavailable 且不零補", async () => {
  const missing = await call("get_market_indices", {}, bucketOf({}));
  assert.equal(missing.status, "unavailable");
  assert.match(missing.reason, /不存在/);
  assert.deepEqual(missing.rows, []);
  assert.equal(missing.asOf, null);

  const broken = await call("get_market_indices", {}, bucketOf({ "v17/market_quotes.json": "{not json" }));
  assert.equal(broken.status, "unavailable");
  assert.match(broken.reason, /JSON/);

  const noRows = await call("get_market_indices", {}, bucketOf({ "v17/market_quotes.json": { data: [] } }));
  assert.equal(noRows.status, "unavailable");
  assert.match(noRows.reason, /rows/);

  const allBad = await call("get_market_indices", {}, bucketOf({ "v17/market_quotes.json": { rows: [quote({ verification_status: "pending" }), quote({ price: null })] } }));
  assert.equal(allBad.status, "unavailable");
  assert.match(allBad.reason, /合格/);

  const noBucket = await call("get_market_indices", {}, undefined);
  assert.equal(noBucket.status, "unavailable");
  assert.match(noBucket.reason, /未設定/);

  const failing = { get: async () => { throw new Error("r2 down"); } };
  const thrown = await call("get_market_indices", {}, failing);
  assert.equal(thrown.status, "unavailable");
  assert.match(thrown.reason, /讀取快照失敗/);
});

test("市場工具不查持倉 DB，且原五工具在無 bucket 時不受影響", async () => {
  const result = await call("get_futures_positions", {}, bucketOf());
  assert.equal(result.status, "ok");
  const { tools } = await rpc("tools/list");
  assert.equal(tools.filter((tool) => tool.name.startsWith("get_market") || tool.name.includes("institutional") || tool.name === "get_vix_indices" || tool.name === "get_futures_positions").length, 4);
});

test("原五工具不被市場層攔截，維持原授權路徑", async () => {
  const { callMarketTool } = await vite.ssrLoadModule("/lib/market-mcp.ts");
  for (const name of ["get_portfolio_summary", "list_holdings", "get_asset_allocation", "list_snapshot_dates", "compare_snapshots"]) {
    assert.equal(await callMarketTool(name, {}, bucketOf()), null, name);
  }
});

test("指數與 VIX 只認自有代碼，繼承名稱不得進入結果", async () => {
  const mixed = [quote({ symbol: "constructor", price: 1 }), quote({ symbol: "__proto__", price: 2 }), quote({ symbol: "TAIEX", price: 3 })];
  const indices = await call("get_market_indices", {}, bucketOf({ "v17/market_quotes.json": { rows: mixed } }));
  assert.equal(indices.status, "partial");
  assert.deepEqual(indices.rows.map((row) => row.symbol), ["TAIEX"]);
  const inheritedOnly = await call("get_market_indices", {}, bucketOf({ "v17/market_quotes.json": { rows: [quote({ symbol: "constructor" })] } }));
  assert.equal(inheritedOnly.status, "unavailable");
  assert.deepEqual(inheritedOnly.rows, []);
  assert.match(await failure("get_market_indices", { symbol: "constructor" }), /symbol/);
  const vix = await call("get_vix_indices", {}, bucketOf({ "v17/market_quotes.json": { rows: [quote({ symbol: "constructor", price: 1 }), quote({ symbol: "VIX", price: 20 })] } }));
  assert.deepEqual(vix.rows.map((row) => row.symbol), ["VIX"]);
  const vixInheritedOnly = await call("get_vix_indices", {}, bucketOf({ "v17/market_quotes.json": { rows: [quote({ symbol: "constructor" })] } }));
  assert.equal(vixInheritedOnly.status, "unavailable");
  assert.deepEqual(vixInheritedOnly.rows, []);
  assert.match(await failure("get_vix_indices", { market: "constructor" }), /market/);
});
