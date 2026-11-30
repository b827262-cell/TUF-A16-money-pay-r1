import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root, resolve: { alias: { "@": root } }, server: { middlewareMode: true }, logLevel: "silent" });
after(() => vite.close());

const { handleMcp } = await vite.ssrLoadModule("/lib/site-mcp.ts");
const { SNAPSHOT_KEYS } = await vite.ssrLoadModule("/lib/market-readonly.ts");

// 合成資料：數值皆為測試用，不代表任何真實持倉、成分或總經數字。
const etfRow = (over = {}) => ({
  trade_date: "2026-11-01", source: "SYNTH-ETF", source_url: "https://example.invalid/e", source_version: "synth-v1",
  fetched_at: "2026-11-01T05:00:00.000+00:00", verification_status: "verified", dataset: "etf_constituents",
  code: "00882", constituent_code: "2330", constituent_name: "台積電", weight_pct: 60, ...over,
});
const macroRow = (over = {}) => ({
  trade_date: "2026-09-01", source: "FRED", source_url: "https://fred.stlouisfed.org/series/FEDFUNDS", source_version: "synth-v1",
  fetched_at: "2026-11-27T05:00:00.000+00:00", verification_status: "verified", dataset: "macro_observations",
  series_id: "FEDFUNDS", value: 3.75, unit: null, release_date: null, ...over,
});

const files = {
  "v17/etf_constituents.json": {
    rows: [
      etfRow({ trade_date: "2026-10-01", weight_pct: 50, fetched_at: "2026-10-01T05:00:00.000+00:00" }),
      etfRow({ trade_date: "2026-11-01" }),
      etfRow({ trade_date: "2026-11-01", constituent_code: "2454", constituent_name: "聯發科", weight_pct: 25 }),
      etfRow({ trade_date: "2026-11-01", code: "009826", constituent_code: "2330", weight_pct: 48 }),
      etfRow({ trade_date: "2026-11-01", code: "009826", constituent_code: "BAD", weight_pct: -1 }),
      etfRow({ trade_date: "2026-11-01", code: "009826", constituent_code: "BAD2", weight_pct: Number.NaN }),
      etfRow({ trade_date: "2026-11-01", code: "009826", constituent_code: "2317", weight_pct: 40 }),
      etfRow({ trade_date: "2026-11-01", code: "009826", constituent_code: "2308", weight_pct: 62 }),
      etfRow({ trade_date: "2026-11-01", code: "00891", weight_pct: 80 }),
      etfRow({ trade_date: "2026-11-01", code: "00757", constituent_code: "2330", weight_pct: 50, source: "SRC-A", source_version: "v1", source_url: "https://example.invalid/a" }),
      etfRow({ trade_date: "2026-11-01", code: "00757", constituent_code: "2454", weight_pct: 30, source: "SRC-B", source_version: "v1", source_url: "https://example.invalid/b" }),
      etfRow({ trade_date: "2026-11-01", code: "00919", constituent_code: "2330", weight_pct: 40, source_version: null }),
      etfRow({ trade_date: "2026-11-01", code: "00919", constituent_code: "2330", weight_pct: 35, source_version: null }),
    ],
  },
  "v17/macro_observations.json": {
    rows: [
      macroRow(),
      macroRow({ series_id: "DEXTAUS", trade_date: "2026-09-02", value: 31.66 }),
      macroRow({ series_id: "CPIAUCSL", trade_date: "2026-10-01", value: 337.476 }),
      macroRow({ series_id: "CPIAUCSL", trade_date: "2026-10-02", value: 2.8, unit: "percent" }),
      macroRow({ series_id: "XYZ", value: 1 }),
      macroRow({ series_id: "BAD", value: "not-a-number" }),
    ],
  },
};

const calls = [];
const bucketOf = (store = files, sink = calls) => ({
  get: async (key) => {
    sink.push(key);
    if (!(key in store)) return null;
    const value = store[key];
    return { text: async () => (typeof value === "string" ? value : JSON.stringify(value)) };
  },
});

const dbThrows = { prepare() { throw new Error("analytics ETF/macro tools must not query the portfolio DB"); } };

const makeDb = ({ imports = [], positions = [], snapshots = [] } = {}) => {
  const prepareCalls = [];
  const run = (sql, values) => ({
    bind: (...next) => run(sql, next),
    async all() {
      if (sql.includes("FROM positions p")) {
        const ids = new Set(imports.map((row) => row.id));
        return { results: positions.filter((row) => ids.has(row.importId)) };
      }
      if (sql.includes("ROW_NUMBER() OVER")) {
        const asOf = values[0] ?? null;
        return { results: imports.filter((row) => row.status === "applied" && row.asOfDate && (!asOf || row.asOfDate <= asOf)) };
      }
      if (sql.includes("portfolio_snapshots")) {
        const asOf = values[0] ?? null;
        return { results: snapshots.filter((row) => !asOf || row.snapshotDate <= asOf) };
      }
      return { results: [] };
    },
    async first() { return null; },
  });
  return {
    prepareCalls,
    prepare(sql) { prepareCalls.push(sql); return run(sql, []); },
  };
};

const rpc = async (...call) => {
  const [method, params, db = dbThrows, bucket] = call;
  const b = call.length > 3 ? bucket : bucketOf();
  const response = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), db, b);
  assert.equal(response.status, 200);
  return (await response.json()).result;
};

const invoke = async (...call) => {
  const [name, args = {}] = call;
  const result = await rpc("tools/call", { name, arguments: args }, ...call.slice(2));
  assert.ok(!result.isError, `expected ${name} to succeed`);
  return JSON.parse(result.content[0].text);
};

const invokeError = async (...call) => {
  const [name, args = {}] = call;
  const result = await rpc("tools/call", { name, arguments: args }, ...call.slice(2));
  assert.ok(result.isError, `expected ${name} to fail`);
  return JSON.parse(result.content[0].text).error;
};

test("tools/list advertises twelve read-only tools; the original five keep their names", async () => {
  const list = await rpc("tools/list");
  assert.equal(list.tools.length, 12);
  assert.ok(list.tools.every((tool) => tool.annotations.readOnlyHint));
  assert.deepEqual(list.tools.slice(0, 5).map((tool) => tool.name), ["get_portfolio_summary", "list_holdings", "get_asset_allocation", "list_snapshot_dates", "compare_snapshots"]);
  assert.deepEqual(list.tools.slice(9).map((tool) => tool.name), ["get_etf_exposure", "get_portfolio_risk", "get_macro_indicators"]);
  const macro = list.tools.find((tool) => tool.name === "get_macro_indicators");
  assert.deepEqual(
    macro.inputSchema.properties.indicator.enum,
    ["FEDFUNDS", "DEXTAUS", "CPIAUCSL", "PCEPI", "DGS2", "DGS10", "DFEDTARL", "DFEDTARU"],
    "總經白名單須含 PCE、2／10 年殖利率與 Fed 目標區間",
  );
  assert.equal(macro.inputSchema.additionalProperties, false);
});

test("get_etf_exposure preserves weights (conservation) and never renormalizes missing coverage", async () => {
  const value = await invoke("get_etf_exposure", { code: "00882" });
  assert.equal(value.status, "partial", "已知權重未達 100% 即明示 partial");
  assert.equal(value.coveragePct, 85);
  assert.equal(value.unknownPct, 15);
  assert.equal(value.coverageTrusted, true);
  assert.equal(value.effectiveDate, "2026-11-01");
  assert.equal(value.weightsRenormalized, false);
  assert.deepEqual(value.rows.map((row) => [row.constituent_code, row.weight_pct]), [["2330", 60], ["2454", 25]]);
});

test("get_etf_exposure marks 80% known weight as partial with 20% unknown", async () => {
  const value = await invoke("get_etf_exposure", { code: "00891" });
  assert.equal(value.status, "partial");
  assert.equal(value.coveragePct, 80);
  assert.equal(value.unknownPct, 20);
  assert.equal(value.weightsRenormalized, false);
  assert.deepEqual(value.rows.map((row) => row.weight_pct), [80]);
});

test("get_etf_exposure refuses to merge mutually exclusive sources at the same effective date", async () => {
  const value = await invoke("get_etf_exposure", { code: "00757" });
  assert.equal(value.status, "unavailable");
  assert.match(value.reason, /不得合併成一份/);
  assert.deepEqual(value.rows, []);
});

test("get_etf_exposure stops claiming trusted coverage when duplicates cannot be attributed to a version", async () => {
  const value = await invoke("get_etf_exposure", { code: "00919" });
  assert.equal(value.status, "partial");
  assert.equal(value.coverageTrusted, false, "同來源重複成分且無版本可分辨時，停止宣稱可信覆蓋");
  assert.equal(value.coveragePct, 35, "同日重複仍以快照較新一列為準");
  assert.ok(value.gaps.some((gap) => gap.includes("無法分辨版本權威")));
});

test("get_etf_exposure at an earlier asOf never takes future constituents", async () => {
  const value = await invoke("get_etf_exposure", { code: "00882", asOf: "2026-10-15" });
  assert.equal(value.effectiveDate, "2026-10-01");
  assert.equal(value.coveragePct, 50);
  assert.deepEqual(value.rows.map((row) => row.constituent_code), ["2330"]);
});

test("get_etf_exposure over-100 weights stay raw and are flagged, not normalized", async () => {
  const value = await invoke("get_etf_exposure", { code: "009826" });
  assert.equal(value.status, "partial");
  assert.equal(value.coverageTrusted, false, "權重超過 100% 時停止宣稱可信覆蓋");
  assert.equal(value.coveragePct, 150);
  assert.equal(value.unknownPct, -50);
  assert.deepEqual(value.rows.map((row) => row.weight_pct), [62, 48, 40]);
  assert.ok(value.gaps.some((gap) => gap.includes("超過 100%")));
  assert.equal(value.skipped, 2);
});

test("get_etf_exposure unavailable paths and input errors", async () => {
  assert.equal((await invoke("get_etf_exposure", { code: "9999" })).status, "unavailable");
  const noKey = await invoke("get_etf_exposure", { code: "00882" }, dbThrows, bucketOf({}));
  assert.equal(noKey.status, "unavailable");
  const noBucket = await invoke("get_etf_exposure", { code: "00882" }, dbThrows, undefined);
  assert.equal(noBucket.status, "unavailable");
  assert.match(await invokeError("get_etf_exposure", {}), /code 必填/);
  assert.match(await invokeError("get_etf_exposure", { code: "00882", asOf: "2026-02-30" }), /YYYY-MM-DD/);
});

test("ETF and macro tools read only whitelisted snapshot keys and never the portfolio DB", async () => {
  const sink = [];
  await invoke("get_etf_exposure", { code: "00882" }, dbThrows, bucketOf(files, sink));
  await invoke("get_macro_indicators", {}, dbThrows, bucketOf(files, sink));
  assert.ok(sink.every((key) => SNAPSHOT_KEYS.includes(key)));
  assert.deepEqual(sink, ["v17/etf_constituents.json", "v17/macro_observations.json"]);
});

const baseImport = (id, asOfDate) => ({ id, filename: `synth-${id}.csv`, sourceKind: "full_asset_csv", asOfDate, status: "applied", parserVersion: 1, createdAt: "2026-11-27T00:00:00" });
const basePosition = (id, importId, over = {}) => ({
  id, importId, assetCode: null, assetName: `合成${id}`, assetType: "基金", currency: "TWD", units: 1, avgCost: 0, marketPrice: 0,
  costBasisTwd: 0, marketValueTwd: 0, pnlTwd: 0, returnPct: 0, dividendTwd: 0, valuationDate: "2026-11-27", lastPurchaseDate: null,
  purchaseDateBasis: "unknown", assetCategory: null, investRegion: null, marketCapTier: null, investStyle: null, industryTheme: null,
  riskRewardLevel: null, sourceKind: "full_asset_csv", ...over,
});

test("get_portfolio_risk merges same-code cross-batch holdings, keeps counts, and reports snapshot drawdown with flows caveat", async () => {
  const db = makeDb({
    imports: [baseImport(1, "2026-11-26"), baseImport(2, "2026-11-27")],
    positions: [
      basePosition(1, 1, { assetCode: "00882", marketValueTwd: 500 }),
      basePosition(2, 2, { assetCode: "00882", marketValueTwd: 300 }),
      basePosition(3, 2, { marketValueTwd: 200 }),
    ],
    snapshots: [
      { snapshotDate: "2026-11-20", marketValueTwd: 1000 },
      { snapshotDate: "2026-11-25", marketValueTwd: 1200 },
      { snapshotDate: "2026-11-27", marketValueTwd: 900 },
    ],
  });
  const value = await invoke("get_portfolio_risk", {}, db, undefined);
  assert.equal(value.status, "ok");
  assert.deepEqual(value.totals, { originalPositionCount: 3, computableSampleCount: 3, totalMarketValueTwd: 1000 });
  assert.equal(value.concentration.method, "HHI");
  assert.ok(Math.abs(value.concentration.hhi - 0.68) < 1e-12);
  assert.ok(Math.abs(value.concentration.effectiveHoldings - 1 / 0.68) < 1e-12);
  assert.equal(value.concentration.maxSingleHoldingPct, 80);
  assert.equal(value.concentration.mergedHoldingCount, 2);
  assert.equal(value.concentration.unidentifiedValueTwd, 200);
  assert.ok(Math.abs(value.concentration.unidentifiedPct - 20) < 1e-12);
  assert.equal(value.snapshotDrawdown.drawdownPct, 25);
  assert.equal(value.snapshotDrawdown.computableObservations, 3);
  assert.equal(value.snapshotDrawdown.peakDate, "2026-11-25");
  assert.equal(value.snapshotDrawdown.troughDate, "2026-11-27");
  assert.match(value.snapshotDrawdown.caveat, /資金流入流出/);
  assert.match(value.snapshotDrawdown.caveat, /波動率或 VaR/);
});

test("get_portfolio_risk honours asOf as the drawdown cutoff and never reads later troughs", async () => {
  const make = () => makeDb({
    imports: [baseImport(1, "2026-11-18")],
    positions: [basePosition(1, 1, { assetCode: "00882", marketValueTwd: 1000 })],
    snapshots: [
      { snapshotDate: "2026-11-18", marketValueTwd: 1000 },
      { snapshotDate: "2026-11-20", marketValueTwd: 1200 },
      { snapshotDate: "2026-11-25", marketValueTwd: 900 },
      { snapshotDate: "2026-11-27", marketValueTwd: 800 },
    ],
  });
  const capped = await invoke("get_portfolio_risk", { asOf: "2026-11-20" }, make(), undefined);
  assert.equal(capped.snapshotDrawdown, null, "截止 2026-11-20 只剩 2 個快照，不得輸出回撤");
  assert.ok(capped.gaps.some((gap) => gap.includes("可比快照僅 2")));
  assert.equal(JSON.stringify(capped).includes("2026-11-25"), false, "asOf 之後的低谷不得出現於輸出");

  const full = await invoke("get_portfolio_risk", {}, make(), undefined);
  assert.equal(full.snapshotDrawdown.peakDate, "2026-11-20");
  assert.equal(full.snapshotDrawdown.troughDate, "2026-11-27");
  assert.ok(Math.abs(full.snapshotDrawdown.drawdownPct - 100 / 3) < 1e-9);
  assert.equal(full.snapshotDrawdown.computableObservations, 4);
});

test("get_portfolio_risk skips pre-peak zeros, keeps post-peak zeros and reports the computable count", async () => {
  const value = await invoke("get_portfolio_risk", {}, makeDb({
    imports: [baseImport(1, "2026-11-27")],
    positions: [basePosition(1, 1, { assetCode: "00882", marketValueTwd: 1000 })],
    snapshots: [
      { snapshotDate: "2026-11-01", marketValueTwd: 0 },
      { snapshotDate: "2026-11-02", marketValueTwd: 0 },
      { snapshotDate: "2026-11-25", marketValueTwd: 1000 },
      { snapshotDate: "2026-11-27", marketValueTwd: 900 },
    ],
  }), undefined);
  assert.equal(value.snapshotDrawdown.drawdownPct, 10);
  assert.equal(value.snapshotDrawdown.peakDate, "2026-11-25");
  assert.equal(value.snapshotDrawdown.troughDate, "2026-11-27");
  assert.equal(value.snapshotDrawdown.observations, 4);
  assert.equal(value.snapshotDrawdown.computableObservations, 2);

  const zeros = await invoke("get_portfolio_risk", {}, makeDb({
    imports: [baseImport(1, "2026-11-27")],
    positions: [basePosition(1, 1, { assetCode: "00882", marketValueTwd: 1000 })],
    snapshots: [
      { snapshotDate: "2026-11-01", marketValueTwd: 0 },
      { snapshotDate: "2026-11-02", marketValueTwd: 0 },
      { snapshotDate: "2026-11-03", marketValueTwd: 0 },
    ],
  }), undefined);
  assert.equal(zeros.snapshotDrawdown, null, "全零序列無正高峰，不得輸出回撤");
  assert.ok(zeros.gaps.some((gap) => gap.includes("皆無正值")));
});

test("get_portfolio_risk reports gaps for invalid values and insufficient snapshots; unavailable without holdings", async () => {
  const db = makeDb({
    imports: [baseImport(1, "2026-11-27")],
    positions: [basePosition(1, 1, { assetCode: "00882", marketValueTwd: 100 }), basePosition(2, 1, { marketValueTwd: -5 })],
    snapshots: [{ snapshotDate: "2026-11-27", marketValueTwd: 95 }],
  });
  const value = await invoke("get_portfolio_risk", {}, db, undefined);
  assert.equal(value.snapshotDrawdown, null);
  assert.ok(value.gaps.some((gap) => gap.includes("非有限非負")));
  assert.ok(value.gaps.some((gap) => gap.includes("可比快照僅 1")));
  assert.equal(value.totals.computableSampleCount, 1);

  const empty = await invoke("get_portfolio_risk", {}, makeDb(), undefined);
  assert.equal(empty.status, "unavailable");
  assert.match(await invokeError("get_portfolio_risk", { asOf: "2026-02-30" }, makeDb(), undefined), /不存在/);
});

test("get_portfolio_risk turns internal query exceptions into the generic message and never leaks SQL or schema", async () => {
  const leaky = {
    prepare() {
      throw new Error('SQLITE_ERROR: no such table: positions while executing "SELECT p.id, p.asset_code FROM positions p JOIN imports"');
    },
  };
  const result = await rpc("tools/call", { name: "get_portfolio_risk", arguments: {} }, leaky, undefined);
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).error, "查詢失敗");
  assert.equal(/SQLITE|SELECT|positions|imports|table/i.test(JSON.stringify(result)), false, "回應不得含 SQL／schema 線索");

  // 快照查詢失敗同樣整體失敗，不得偽裝成「0 個快照」的缺值缺口。
  const snapshotLeak = makeDb({ imports: [baseImport(1, "2026-11-27")], positions: [basePosition(1, 1, { assetCode: "00882", marketValueTwd: 1000 })] });
  const originalPrepare = snapshotLeak.prepare.bind(snapshotLeak);
  snapshotLeak.prepare = (sql) => {
    if (sql.includes("portfolio_snapshots")) throw new Error("D1_ERROR: internal storage error on portfolio_snapshots");
    return originalPrepare(sql);
  };
  const snapResult = await rpc("tools/call", { name: "get_portfolio_risk", arguments: {} }, snapshotLeak, undefined);
  assert.equal(snapResult.isError, true);
  assert.equal(JSON.parse(snapResult.content[0].text).error, "查詢失敗");
  assert.equal(/D1_ERROR|portfolio_snapshots|storage/i.test(JSON.stringify(snapResult)), false, "回應不得含快照查詢錯誤細節");
});

test("get_macro_indicators keeps series id, units, observation dates and expresses unknown release dates", async () => {
  const value = await invoke("get_macro_indicators", {});
  assert.equal(value.status, "partial", "八條序列只提供三條");
  assert.equal(value.count, 3);
  assert.equal(value.skipped, 3, "白名單外、壞值與單位不符各拒收一筆");
  assert.deepEqual(value.missing, ["PCEPI", "DGS2", "DGS10", "DFEDTARL", "DFEDTARU"]);
  assert.ok(value.gaps.some((gap) => gap.includes("單位") && gap.includes("拒收")));
  const bySeries = new Map(value.rows.map((row) => [row.series_id, row]));
  assert.equal(bySeries.get("FEDFUNDS").unit, "percent");
  assert.equal(bySeries.get("DEXTAUS").unit, "TWD_per_USD");
  assert.equal(bySeries.get("CPIAUCSL").unit, "index_1982_84=100");
  assert.match(bySeries.get("CPIAUCSL").note, /指數水準，不是年增率/);
  assert.equal(bySeries.get("FEDFUNDS").release_date, null);
  assert.match(bySeries.get("FEDFUNDS").release_date_note, /未知/);
});

test("get_macro_indicators filters, reports missing series and rejects bad inputs", async () => {
  const single = await invoke("get_macro_indicators", { indicator: "DEXTAUS" });
  assert.equal(single.count, 1);
  assert.deepEqual(single.missing, []);

  const partial = await invoke("get_macro_indicators", {}, dbThrows, bucketOf({ "v17/macro_observations.json": { rows: [macroRow()] } }));
  assert.equal(partial.status, "partial");
  assert.deepEqual(partial.missing, ["DEXTAUS", "CPIAUCSL", "PCEPI", "DGS2", "DGS10", "DFEDTARL", "DFEDTARU"]);

  assert.match(await invokeError("get_macro_indicators", { indicator: "XYZ" }), /indicator 僅接受/);
  assert.match(await invokeError("get_macro_indicators", { from: "2026-11-27", to: "2026-11-01" }), /不可晚於/);
  const none = await invoke("get_macro_indicators", {}, dbThrows, bucketOf({}));
  assert.equal(none.status, "unavailable");
});

test("get_macro_indicators accepts PCE, Treasury yields and Fed target range with their own units", async () => {
  const macroOnly = {
    "v17/macro_observations.json": {
      rows: [
        macroRow({ series_id: "PCEPI", trade_date: "2026-09-01", value: 124.5, unit: "index_2017=100" }),
        macroRow({ series_id: "DGS2", trade_date: "2026-11-27", value: 4.25, unit: "percent" }),
        macroRow({ series_id: "DGS10", trade_date: "2026-11-27", value: 4.5, unit: "percent" }),
        macroRow({ series_id: "DFEDTARL", trade_date: "2026-11-27", value: 3.75, unit: "percent" }),
        macroRow({ series_id: "DFEDTARU", trade_date: "2026-11-27", value: 4, unit: "percent" }),
      ],
    },
  };
  const value = await invoke("get_macro_indicators", {}, dbThrows, bucketOf(macroOnly));
  assert.equal(value.status, "partial", "舊三條未提供即為缺項");
  assert.equal(value.count, 5);
  assert.equal(value.skipped, 0);
  assert.deepEqual(value.missing, ["FEDFUNDS", "DEXTAUS", "CPIAUCSL"]);

  const bySeries = new Map(value.rows.map((row) => [row.series_id, row]));
  assert.equal(bySeries.get("PCEPI").unit, "index_2017=100");
  assert.equal(bySeries.get("PCEPI").label, "個人消費支出物價指數");
  assert.match(bySeries.get("PCEPI").note, /2017=100/);
  assert.match(bySeries.get("PCEPI").note, /不是年增率/);
  assert.equal(bySeries.get("PCEPI").value, 124.5);

  assert.equal(bySeries.get("DGS2").unit, "percent");
  assert.equal(bySeries.get("DGS10").unit, "percent");
  assert.match(bySeries.get("DGS10").note, /常數到期殖利率/);
  assert.equal(bySeries.get("DGS10").value, 4.5);

  const low = bySeries.get("DFEDTARL");
  const high = bySeries.get("DFEDTARU");
  assert.equal(low.label, "Fed 目標區間下限");
  assert.equal(high.label, "Fed 目標區間上限");
  assert.equal(low.value, 3.75);
  assert.equal(high.value, 4);
  assert.equal(low.unit, "percent");
  assert.equal(high.unit, "percent");
  assert.match(low.note, /不可相加或平均/);
  assert.notEqual(low.label, high.label, "上下限各自成列，不合併");
});

test("get_macro_indicators rejects rows whose unit contradicts the series meaning", async () => {
  const mismatched = {
    "v17/macro_observations.json": {
      rows: [
        macroRow({ series_id: "PCEPI", unit: "percent", value: 2.8 }),
        macroRow({ series_id: "DGS10", unit: "index_2017=100", value: 4.5 }),
        macroRow({ series_id: "DGS2", unit: "percent", value: 4.25 }),
      ],
    },
  };
  const value = await invoke("get_macro_indicators", {}, dbThrows, bucketOf(mismatched));
  assert.equal(value.count, 1, "只有 DGS2 單位正確");
  assert.equal(value.skipped, 2);
  assert.equal(value.rows[0].series_id, "DGS2");
  assert.ok(value.gaps.some((gap) => gap.includes("2 筆") && gap.includes("拒收")));
  assert.deepEqual(value.missing, ["FEDFUNDS", "DEXTAUS", "CPIAUCSL", "PCEPI", "DGS10", "DFEDTARL", "DFEDTARU"]);
});

test("get_macro_indicators keeps observation date separate from release date", async () => {
  const dated = {
    "v17/macro_observations.json": {
      rows: [
        macroRow({ series_id: "DGS10", trade_date: "2026-11-27", value: 4.5, unit: "percent", release_date: "2026-12-01" }),
        macroRow({ series_id: "DFEDTARL", trade_date: "2026-11-27", value: 3.75, unit: "percent", release_date: "2026-13-01" }),
      ],
    },
  };
  const value = await invoke("get_macro_indicators", {}, dbThrows, bucketOf(dated));
  assert.equal(value.count, 1, "非法發布日整列拒收");
  assert.equal(value.skipped, 1);
  const row = value.rows[0];
  assert.equal(row.trade_date, "2026-11-27", "觀測日保持原值");
  assert.equal(row.release_date, "2026-12-01", "發布日另存，不覆蓋觀測日");
  assert.equal(row.release_date_note, null);
  assert.equal(row.asOf ?? value.asOf, "2026-11-27");
});

test("get_macro_indicators filters by the new series ids and reports them as present", async () => {
  const onlyPce = {
    "v17/macro_observations.json": {
      rows: [macroRow({ series_id: "PCEPI", trade_date: "2026-09-01", value: 124.5, unit: "index_2017=100" })],
    },
  };
  const value = await invoke("get_macro_indicators", { indicator: "PCEPI" }, dbThrows, bucketOf(onlyPce));
  assert.equal(value.count, 1);
  assert.deepEqual(value.missing, [], "指定 indicator 時不列其他缺項");
  assert.equal(value.rows[0].series_id, "PCEPI");
  assert.equal(value.rows[0].unit, "index_2017=100");
});
