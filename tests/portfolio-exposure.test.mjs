// V21：投組曝險純函式契約測試。全部合成資料，不連 DB／R2／API。
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({
  appType: "custom",
  configFile: false,
  root,
  resolve: { alias: { "@": root } },
  server: { middlewareMode: true },
  logLevel: "silent",
});
after(() => vite.close());

const { computeExposure, planEtfLookThrough, UNCLASSIFIED } = await vite.ssrLoadModule("/lib/portfolio-exposure.ts");

const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, got ${actual}`);

const position = (over = {}) => ({
  id: 1,
  importId: null,
  assetCode: "2330",
  assetName: "合成標的",
  assetType: "股票",
  currency: "TWD",
  units: 1,
  avgCost: 1,
  marketPrice: 1,
  costBasisTwd: 1,
  marketValueTwd: 1000,
  pnlTwd: 0,
  returnPct: 0,
  dividendTwd: 0,
  valuationDate: "2026-11-27",
  lastPurchaseDate: null,
  purchaseDateBasis: "unknown",
  assetCategory: "stock",
  investRegion: "taiwan",
  marketCapTier: null,
  investStyle: null,
  industryTheme: null,
  riskRewardLevel: null,
  sourceKind: "stock_csv",
  ...over,
});

const etf = (over = {}) => position({ assetCode: "00882", assetName: "合成 ETF", assetCategory: "etf_stock", ...over });

const constituents = (code, effectiveDate, rows, source = "SYNTH") => ({
  code,
  effectiveDate,
  rows: rows.map(([constituent_code, weight_pct]) => ({
    constituent_code,
    weight_pct,
    source,
    source_version: "v1",
  })),
});

const bucket = (breakdown, key) => breakdown.buckets.find((item) => item.key === key);

test("三維彙總：市值、占比與樣本數一致，分類不互相取代", async () => {
  const report = computeExposure([
    position({ id: 1, marketValueTwd: 600, assetCategory: "stock", investRegion: "taiwan", currency: "TWD" }),
    position({ id: 2, marketValueTwd: 300, assetCategory: "bond_fund", investRegion: "global", currency: "USD" }),
    position({ id: 3, marketValueTwd: 100, assetCategory: "money_market_fund", investRegion: "usa", currency: "USD" }),
  ]);

  assert.equal(report.totalTwd, 1000);
  assert.equal(report.includedCount, 3);
  assert.equal(report.excludedCount, 0);
  assert.equal(report.byAssetCategory.buckets.length, 3);
  assert.equal(report.byRegion.buckets.length, 3);
  assert.equal(report.byCurrency.buckets.length, 2);
  near(bucket(report.byAssetCategory, "stock").sharePct, 60, "stock share");
  near(bucket(report.byAssetCategory, "bond_fund").sharePct, 30, "bond share");
  near(bucket(report.byCurrency, "USD").valueTwd, 400, "usd total");
  near(bucket(report.byCurrency, "USD").sharePct, 40, "usd share");
  assert.equal(bucket(report.byAssetCategory, "stock").label, "股票／證券");
  assert.equal(bucket(report.byRegion, "global").label, "全球");
  assert.equal(report.lookThrough.status, "unavailable");
  assert.equal(report.lookThrough.etfCount, 0);
  assert.equal(report.lookThrough.coveragePct, null);
});

test("同代碼 ETF 先合併，再乘原始權重（80/20），不重正規化", async () => {
  const report = computeExposure(
    [
      etf({ id: 1, marketValueTwd: 1000, currency: "TWD", valuationDate: "2026-11-27" }),
      etf({ id: 2, marketValueTwd: 500, currency: "TWD", valuationDate: "2026-11-27" }),
    ],
    [constituents("00882", "2026-11-27", [["2330", 80], ["2317", 20]])],
  );

  assert.equal(report.lookThrough.etfCount, 1);
  assert.equal(report.lookThrough.trustedCount, 1);
  assert.equal(report.lookThrough.untrustedCount, 0);
  assert.equal(report.lookThrough.status, "ok");
  assert.equal(report.lookThrough.etfValueTwd, 1500);
  const group = report.lookThrough.groups[0];
  assert.equal(group.holdingCount, 2);
  assert.equal(group.valueTwd, 1500);
  assert.equal(group.effectiveDate, "2026-11-27");
  assert.equal(group.asOfMatch, true);
  near(group.coveragePct, 100, "coverage");
  near(group.coveredTwd, 1500, "covered");
  near(group.unknownTwd, 0, "unknown");
  near(report.lookThrough.slices.find((item) => item.constituentCode === "2330").valueTwd, 1200, "2330");
  near(report.lookThrough.slices.find((item) => item.constituentCode === "2317").valueTwd, 300, "2317");
  assert.equal(report.lookThrough.weightsRenormalized, false);
  assert.equal(report.lookThrough.coveragePct, 100);
});

test("權重合計超過 100%：視為不可信，全額未知且不縮放", async () => {
  const report = computeExposure(
    [etf({ marketValueTwd: 1500 })],
    [constituents("00882", "2026-11-27", [["2330", 80], ["2317", 30]])],
  );
  const group = report.lookThrough.groups[0];
  assert.equal(group.status, "unavailable");
  assert.match(group.reason, /超過 100%/);
  assert.equal(group.coveredTwd, 0);
  assert.equal(group.unknownTwd, 1500);
  assert.equal(group.coveragePct, null);
  assert.deepEqual(report.lookThrough.slices, []);
  assert.equal(report.lookThrough.status, "partial");
  assert.equal(report.lookThrough.untrustedCount, 1);
  near(report.lookThrough.coveragePct, 0, "coverage stays 0");
});

test("沒有可用權重：全額未知，不當成 0% 也不補值", async () => {
  const noWeight = computeExposure(
    [etf({ marketValueTwd: 800 })],
    [{ code: "00882", effectiveDate: "2026-11-27", rows: [{ constituent_code: "2330", weight_pct: null, source: "SYNTH" }] }],
  );
  const group = noWeight.lookThrough.groups[0];
  assert.equal(group.status, "unavailable");
  assert.match(group.reason, /權重/);
  assert.equal(group.unknownTwd, 800);
  assert.equal(group.coveredTwd, 0);

  const noSet = computeExposure([etf({ marketValueTwd: 800 })]);
  assert.equal(noSet.lookThrough.groups[0].status, "unavailable");
  assert.equal(noSet.lookThrough.groups[0].unknownTwd, 800);
  assert.match(noSet.lookThrough.groups[0].reason, /成分資料/);
});

test("部分權重：已揭露按比例計算，未知比重保留為未知", async () => {
  const report = computeExposure(
    [etf({ marketValueTwd: 1000 })],
    [constituents("00882", "2026-11-27", [["2330", 60], ["2317", 25]])],
  );
  const group = report.lookThrough.groups[0];
  assert.equal(group.status, "partial");
  near(group.coveragePct, 85, "coverage");
  near(group.coveredTwd, 850, "covered");
  near(group.unknownTwd, 150, "unknown retained");
  assert.equal(report.lookThrough.status, "partial");
  near(report.lookThrough.coveragePct, 85, "overall coverage");
});

test("成分日期：只取持倉日當日或之前，未來成分不得採用", async () => {
  const future = computeExposure(
    [etf({ marketValueTwd: 500, valuationDate: "2026-11-27" })],
    [constituents("00882", "2026-11-28", [["2330", 100]])],
  );
  assert.equal(future.lookThrough.groups[0].status, "unavailable");
  assert.match(future.lookThrough.groups[0].reason, /2026-11-27/);
  assert.equal(future.lookThrough.groups[0].unknownTwd, 500);

  const picked = computeExposure(
    [etf({ marketValueTwd: 500, valuationDate: "2026-11-27" })],
    [
      constituents("00882", "2026-11-26", [["2330", 50], ["2317", 50]]),
      constituents("00882", "2026-11-27", [["2330", 100]]),
    ],
  );
  const group = picked.lookThrough.groups[0];
  assert.equal(group.effectiveDate, "2026-11-27");
  assert.equal(group.asOfMatch, true);
  assert.deepEqual(picked.lookThrough.slices.map((item) => item.constituentCode), ["2330"]);
  near(picked.lookThrough.slices[0].valueTwd, 500, "latest set applied");
});

test("同一生效日混用兩個來源：不可信，不併成一份", async () => {
  const report = computeExposure(
    [etf({ marketValueTwd: 1000 })],
    [
      { code: "00882", effectiveDate: "2026-11-27", rows: [{ constituent_code: "2330", weight_pct: 50, source: "SYNTH_A" }] },
      { code: "00882", effectiveDate: "2026-11-27", rows: [{ constituent_code: "2317", weight_pct: 50, source: "SYNTH_B" }] },
    ],
  );
  const group = report.lookThrough.groups[0];
  assert.equal(group.status, "unavailable");
  assert.match(group.reason, /多個來源/);
  assert.equal(group.unknownTwd, 1000);
});

test("重複成分代碼：不可信，避免重複計價", async () => {
  const report = computeExposure(
    [etf({ marketValueTwd: 1000 })],
    [constituents("00882", "2026-11-27", [["2330", 50], ["2330", 30]])],
  );
  const group = report.lookThrough.groups[0];
  assert.equal(group.status, "unavailable");
  assert.match(group.reason, /重複/);
  assert.equal(group.unknownTwd, 1000);
});

test("多檔 ETF 的同一成分合併揭露，仍與直接庫存分開", async () => {
  const report = computeExposure(
    [
      position({ id: 1, marketValueTwd: 500, assetCategory: "stock", assetCode: "2330" }),
      etf({ id: 2, assetCode: "00882", marketValueTwd: 1000 }),
      etf({ id: 3, assetCode: "00900", marketValueTwd: 1000 }),
    ],
    [
      constituents("00882", "2026-11-27", [["2330", 100]]),
      constituents("00900", "2026-11-27", [["2330", 50], ["2317", 50]]),
    ],
  );
  near(bucket(report.byAssetCategory, "stock").valueTwd, 500, "direct stock untouched");
  near(bucket(report.byAssetCategory, "etf_stock").valueTwd, 2000, "etf kept separate category");
  assert.equal(report.totalTwd, 2500);
  assert.equal(report.lookThrough.etfValueTwd, 2000);
  near(report.lookThrough.coveredTwd, 2000, "look-through covers etf only");
  const merged = report.lookThrough.slices.find((item) => item.constituentCode === "2330");
  near(merged.valueTwd, 1500, "2330 via two etfs");
  assert.equal(merged.etfCount, 2);
  assert.equal(report.lookThrough.slices.find((item) => item.constituentCode === "2317").valueTwd, 500);
});

test("無分類、無幣別與零資產都保留，不被丟棄", async () => {
  const report = computeExposure([
    position({ id: 1, marketValueTwd: 400, assetCategory: null, investRegion: null, currency: "" }),
    position({ id: 2, marketValueTwd: 0, assetCategory: "stock", investRegion: "taiwan", currency: "TWD" }),
  ]);

  assert.equal(report.totalTwd, 400);
  assert.equal(report.includedCount, 2);
  const unknownCategory = bucket(report.byAssetCategory, UNCLASSIFIED);
  assert.equal(unknownCategory.valueTwd, 400);
  assert.equal(unknownCategory.count, 1);
  assert.equal(unknownCategory.label, "未分類");
  assert.equal(report.byAssetCategory.unknownTwd, 400);
  assert.equal(report.byRegion.unknownTwd, 400);
  assert.equal(report.byCurrency.unknownTwd, 400);
  assert.equal(bucket(report.byCurrency, UNCLASSIFIED).label, "未標示幣別");
  assert.equal(bucket(report.byAssetCategory, "stock").valueTwd, 0);
  assert.equal(bucket(report.byAssetCategory, "stock").count, 1);
  near(unknownCategory.sharePct, 100, "unknown share");
});

test("零資產：分母為 0，占比一律 null 而非 0 或 NaN", async () => {
  const empty = computeExposure([]);
  assert.equal(empty.totalTwd, 0);
  assert.equal(empty.includedCount, 0);
  assert.deepEqual(empty.byAssetCategory.buckets, []);
  assert.equal(empty.lookThrough.coveragePct, null);

  const zero = computeExposure([position({ marketValueTwd: 0 })]);
  assert.equal(zero.totalTwd, 0);
  assert.equal(zero.byAssetCategory.buckets.length, 1);
  assert.equal(zero.byAssetCategory.buckets[0].sharePct, null);
  assert.equal(zero.byCurrency.buckets[0].sharePct, null);
});

test("負值、NaN、Infinity 一律排除並計數，不進分母", async () => {
  const report = computeExposure([
    position({ id: 1, marketValueTwd: 100 }),
    position({ id: 2, marketValueTwd: -1 }),
    position({ id: 3, marketValueTwd: Number.NaN }),
    position({ id: 4, marketValueTwd: Number.POSITIVE_INFINITY }),
  ]);
  assert.equal(report.includedCount, 1);
  assert.equal(report.excludedCount, 3);
  assert.equal(report.totalTwd, 100);
  assert.equal(report.byAssetCategory.includedCount, 1);
  assert.equal(report.byAssetCategory.excludedCount, 3);
  near(bucket(report.byAssetCategory, "stock").sharePct, 100, "only usable value counts");
});

test("計價幣別只作計價單位，明確標示不是匯率曝險", async () => {
  const report = computeExposure([position({ marketValueTwd: 100, currency: "usd" })]);
  assert.equal(report.byCurrency.basis, "denomination");
  assert.equal(report.byCurrency.fxExposure, false);
  assert.match(report.byCurrency.note, /不代表匯率曝險/);
  assert.equal(bucket(report.byCurrency, "USD").valueTwd, 100);
});

test("混合估值日：成分不得晚於同代碼較早的已知估值日", async () => {
  const batches = [
    etf({ id: 1, marketValueTwd: 1000, valuationDate: "2026-11-20" }),
    etf({ id: 2, marketValueTwd: 500, valuationDate: "2026-11-27" }),
  ];

  const later = computeExposure(batches, [constituents("00882", "2026-11-27", [["2330", 100]])]);
  const laterGroup = later.lookThrough.groups[0];
  assert.equal(laterGroup.status, "unavailable");
  assert.equal(laterGroup.valuationDate, "2026-11-20", "取較早已知估值日");
  assert.equal(laterGroup.unknownTwd, 1500, "全額未知，不套用較晚成分");
  assert.match(laterGroup.reason, /2026-11-20/);
  assert.deepEqual(later.lookThrough.slices, []);

  const earlier = computeExposure(batches, [constituents("00882", "2026-11-20", [["2330", 80], ["2317", 20]])]);
  const earlierGroup = earlier.lookThrough.groups[0];
  assert.equal(earlierGroup.status, "ok");
  assert.equal(earlierGroup.effectiveDate, "2026-11-20");
  assert.equal(earlierGroup.asOfMatch, true);
  near(earlierGroup.coveredTwd, 1500, "合併後市值套用較早成分");
  near(earlier.lookThrough.slices.find((item) => item.constituentCode === "2330").valueTwd, 1200, "2330");
});

test("混合估值日：較晚批次成分不得回頭套用到較早批次以外的日期", async () => {
  const report = computeExposure(
    [
      etf({ id: 1, marketValueTwd: 1000, valuationDate: "2026-11-20" }),
      etf({ id: 2, marketValueTwd: 500, valuationDate: null }),
    ],
    [constituents("00882", "2026-11-27", [["2330", 100]])],
  );
  const group = report.lookThrough.groups[0];
  assert.equal(group.valuationDate, "2026-11-20");
  assert.equal(group.status, "unavailable");
  assert.equal(group.unknownTwd, 1500);
});

test("查詢截止：沒有估值日時成分仍不得晚於 asOf", async () => {
  const positions = [etf({ marketValueTwd: 900, valuationDate: null })];

  const beyond = computeExposure(positions, [constituents("00882", "2026-11-27", [["2330", 100]])], { asOf: "2026-11-20" });
  const beyondGroup = beyond.lookThrough.groups[0];
  assert.equal(beyondGroup.status, "unavailable");
  assert.equal(beyondGroup.unknownTwd, 900);
  assert.match(beyondGroup.reason, /2026-11-20/);
  assert.equal(beyondGroup.asOfMatch, null);

  const within = computeExposure(positions, [constituents("00882", "2026-11-20", [["2330", 100]])], { asOf: "2026-11-20" });
  const withinGroup = within.lookThrough.groups[0];
  assert.equal(withinGroup.status, "ok");
  assert.equal(withinGroup.effectiveDate, "2026-11-20");
  assert.equal(withinGroup.asOfMatch, true);
  near(withinGroup.coveredTwd, 900, "covered");
});

test("查詢計畫：每檔 ETF 各用自己的截止日（較早已知估值日與使用者截止取小）", async () => {
  const positions = [
    etf({ id: 1, assetCode: "00882", marketValueTwd: 1000, valuationDate: "2026-11-20" }),
    etf({ id: 2, assetCode: "00882", marketValueTwd: 500, valuationDate: "2026-11-27" }),
    etf({ id: 3, assetCode: "00900", marketValueTwd: 700, valuationDate: "2026-11-25" }),
    position({ id: 4, marketValueTwd: 300, assetCategory: "stock" }),
  ];

  const plans = planEtfLookThrough(positions, "2026-11-26");
  assert.equal(plans.length, 2, "每個代碼只有一筆計畫，且不含非 ETF");
  const a = plans.find((plan) => plan.code === "00882");
  const b = plans.find((plan) => plan.code === "00900");
  assert.equal(a.valueTwd, 1500, "同代碼先合併");
  assert.equal(a.holdingCount, 2);
  assert.equal(a.earliestValuationDate, "2026-11-20");
  assert.equal(a.cutoff, "2026-11-20", "較早估值日優先於使用者截止");
  assert.equal(b.cutoff, "2026-11-25", "未超過使用者截止時用自己的最早日");

  const tight = planEtfLookThrough(positions, "2026-11-19");
  assert.ok(tight.every((plan) => plan.cutoff === "2026-11-19"), "使用者截止較小時以截止為準");
  assert.ok(planEtfLookThrough(positions, null).every((plan) => plan.cutoff === plan.earliestValuationDate));
});

test("晚期成分不擋早期可用成分：截止 11-20 時仍採 11-20 版本", async () => {
  const positions = [
    etf({ id: 1, marketValueTwd: 1000, valuationDate: "2026-11-20" }),
    etf({ id: 2, marketValueTwd: 500, valuationDate: "2026-11-27" }),
  ];
  const sets = [
    constituents("00882", "2026-11-20", [["2330", 100]]),
    constituents("00882", "2026-11-27", [["2317", 100]]),
  ];

  const report = computeExposure(positions, sets, { asOf: "2026-11-20" });
  const group = report.lookThrough.groups[0];
  assert.equal(group.status, "ok");
  assert.equal(group.effectiveDate, "2026-11-20");
  assert.equal(group.unknownTwd, 0);
  assert.deepEqual(report.lookThrough.slices.map((item) => item.constituentCode), ["2330"]);
  near(report.lookThrough.slices[0].valueTwd, 1500, "合併市值套用早期版本");
});

test("兩個 ETF 不同截止日：各自採用自己可用的成分版本", async () => {
  const positions = [
    etf({ id: 1, assetCode: "00882", marketValueTwd: 1000, valuationDate: "2026-11-20" }),
    etf({ id: 2, assetCode: "00900", marketValueTwd: 800, valuationDate: "2026-11-25" }),
  ];
  const sets = [
    constituents("00882", "2026-11-20", [["2330", 100]]),
    constituents("00882", "2026-11-27", [["2317", 100]]),
    constituents("00900", "2026-11-25", [["2454", 50], ["2412", 50]]),
  ];

  const report = computeExposure(positions, sets, { asOf: "2026-11-26" });
  const a = report.lookThrough.groups.find((group) => group.code === "00882");
  const b = report.lookThrough.groups.find((group) => group.code === "00900");
  assert.equal(a.effectiveDate, "2026-11-20");
  assert.equal(a.status, "ok");
  assert.equal(b.effectiveDate, "2026-11-25");
  assert.equal(b.status, "ok");
  assert.deepEqual(report.lookThrough.slices.map((item) => item.constituentCode).sort(), ["2330", "2412", "2454"]);
  near(report.lookThrough.coveredTwd, 1800, "兩檔各自揭露");
  near(report.lookThrough.unknownTwd, 0, "無未知");
});
