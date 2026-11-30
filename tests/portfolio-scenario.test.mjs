import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root, resolve: { alias: { "@": root } }, server: { middlewareMode: true } });
after(() => vite.close());
const { estimateScenarioImpact } = await vite.ssrLoadModule("/lib/portfolio-scenario.ts");

test("全覆蓋：守恆、估計加總與比率 1", () => {
  const r = estimateScenarioImpact({ dimension: "資產類型", groups: [
    { key: "基金", marketValueTwd: 600, impactPct: 10 },
    { key: "證券", marketValueTwd: 400, impactPct: -20 },
  ] });
  assert.equal(r.totals.totalMarketValueTwd, 1000);
  assert.equal(r.totals.coveredMarketValueTwd, 1000);
  assert.equal(r.totals.coveredMarketValueTwd + r.totals.uncoveredMarketValueTwd, r.totals.totalMarketValueTwd);
  assert.equal(r.totals.estimatedPnlTwd, 60 - 80);
  assert.equal(r.totals.coveredRatio, 1);
  assert.equal(r.totals.usableSampleCount, 2);
  assert.equal(r.gaps.length, 0);
});

test("部分覆蓋：零衝擊算已覆蓋、未設定明列且不當 0", () => {
  const r = estimateScenarioImpact({ dimension: "区域", groups: [
    { key: "TW", marketValueTwd: 600, impactPct: 10 },
    { key: "US", marketValueTwd: 300 },
    { key: "MM", marketValueTwd: 100, impactPct: 0 },
  ] });
  assert.equal(r.totals.estimatedPnlTwd, 60);
  assert.equal(r.totals.coveredMarketValueTwd, 700);
  assert.equal(r.totals.uncoveredMarketValueTwd, 300);
  assert.equal(r.totals.coveredRatio, 0.7);
  assert.equal(r.totals.usableSampleCount, 2);
  const gap = r.gaps.join("\n");
  assert.match(gap, /US/);
  assert.match(gap, /300/);
  assert.match(gap, /30%/);
  const us = r.groups.find((g) => g.key === "US");
  assert.equal(us.impactPct, null);
  assert.equal(us.estimatedPnlTwd, null);
});

test("無覆蓋：估計為 null，不宣稱 0", () => {
  const r = estimateScenarioImpact({ dimension: "幣別", groups: [
    { key: "TWD", marketValueTwd: 500 },
    { key: "USD", marketValueTwd: 500 },
  ] });
  assert.equal(r.totals.estimatedPnlTwd, null);
  assert.equal(r.totals.coveredMarketValueTwd, 0);
  assert.equal(r.totals.uncoveredMarketValueTwd, 1000);
  assert.ok(r.gaps.some((g) => g.includes("不提供估計損益")));
});

test("邊界：−100% 下限、正衝擊嚴格有限、零總值比率 null", () => {
  const floor = estimateScenarioImpact({ dimension: "d", groups: [{ key: "a", marketValueTwd: 200, impactPct: -100 }] });
  assert.equal(floor.totals.estimatedPnlTwd, -200);
  const big = estimateScenarioImpact({ dimension: "d", groups: [{ key: "a", marketValueTwd: 1000, impactPct: 250 }] });
  assert.equal(big.totals.estimatedPnlTwd, 2500);
  const zero = estimateScenarioImpact({ dimension: "d", groups: [{ key: "a", marketValueTwd: 0, impactPct: 50 }] });
  assert.equal(zero.totals.coveredRatio, null);
  assert.equal(zero.totals.estimatedPnlTwd, 0);
  assert.ok(zero.gaps.some((g) => g.includes("總市值為 0")));
});

test("拒絕：重複分組、壞市值、壞衝擊", () => {
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [
    { key: "x", marketValueTwd: 1, impactPct: 5 }, { key: "x ", marketValueTwd: 2, impactPct: 5 },
  ] }), /重複/);
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [{ key: "x", marketValueTwd: -5, impactPct: 5 }] }), /有限非負/);
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [{ key: "x", marketValueTwd: NaN, impactPct: 5 }] }), /有限非負/);
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [{ key: "x", marketValueTwd: 1, impactPct: -100.1 }] }), /下限/);
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [{ key: "x", marketValueTwd: 1, impactPct: Number.POSITIVE_INFINITY }] }), /有限/);
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [{ key: "x", marketValueTwd: 1, impactPct: "5" }] }), /有限/);
  assert.throws(() => estimateScenarioImpact({ dimension: "d", groups: [{ key: "  ", marketValueTwd: 1 }] }), /非空字串/);
});

test("限制說明：靜態情境、未含資金流／匯率、不建議交易", () => {
  const r = estimateScenarioImpact({ dimension: "d", groups: [{ key: "a", marketValueTwd: 100, impactPct: 1 }] });
  const text = r.limitations.join("\n");
  assert.match(text, /靜態情境/);
  assert.match(text, /未含資金流/);
  assert.match(text, /匯率未建模/);
  assert.match(text, /不預測價格/);
  assert.match(text, /不構成交易建議/);
});
