import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root, resolve: { alias: { "@": root } }, server: { middlewareMode: true } });
after(() => vite.close());
const { fromPosition, readAssetCsv, inScope, sumKnown, totalPnl, ratio } = await vite.ssrLoadModule("/lib/holding-analysis.ts");
const base = { id: 1, assetName: "Example", assetType: "證券", assetCategory: "stock", sourceKind: "stock_csv", marketValueTwd: 110, costBasisTwd: 100, dividendTwd: 1 };

test("classifies broker names without treating every historical security as an individual stock", () => {
  const etf = fromPosition({ ...base, assetName: "中信中國高股息" });
  assert.equal(etf.code, "00882");
  assert.equal(etf.kind, "etf");
  assert.equal(fromPosition({ ...base, assetName: "統一" }).kind, "stock");
  assert.equal(fromPosition(base).kind, "security");
  assert.equal(inScope(etf, "securities"), true);
  assert.equal(inScope(etf, "fund"), false);
  assert.equal(fromPosition({ ...base, assetType: "基金", assetCategory: "stock_fund", assetCode: "0815" }).kind, "fund");
});

test("preserves partial, zero-cost, and missing return data", () => {
  const p = fromPosition(base);
  assert.equal(totalPnl(p), 11);
  assert.equal(totalPnl(fromPosition({ ...base, costBasisTwd: 0 })), null);
  assert.equal(ratio(0, 0), null);
  assert.equal(sumKnown([null, 100]), null);
  assert.equal(ratio(sumKnown([11, -1]), sumKnown([100, 400])), 2);
});

test("reads consolidated CSV with quoted names and leading zeros, including pending transfers", () => {
  const csv = '\uFEFF資產大類,標的代碼,標的名稱,參考市值(TWD),投資成本(TWD),累計配息(TWD)\r\n台股ETF,00981A,"名稱,甲","1,100",1000,5\r\n境外基金,0817,在途,0,0,0';
  const [equity, pending] = readAssetCsv(csv);
  assert.equal(equity.name, "名稱,甲");
  assert.equal(equity.kind, "etf");
  assert.equal(equity.value, 1100);
  assert.equal(totalPnl(equity), 105);
  assert.equal(pending.code, "0817");
  assert.equal(pending.value, 0);
  assert.throws(() => readAssetCsv("名稱,市值\nA,1"), /缺少欄位/);
  assert.throws(() => readAssetCsv(csv.replace('"1,100"', "oops")), /有效數字/);
});

test("home exposes the new route and the analysis page renders its primary controls", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { default: Home } = await vite.ssrLoadModule("/app/page.tsx");
  const { default: Analysis } = await vite.ssrLoadModule("/app/analysis/page.tsx");
  assert.match(renderToStaticMarkup(createElement(Home)), /href="\/analysis"/);
  const html = renderToStaticMarkup(createElement(Analysis));
  assert.match(html, /基金・股票與 ETF 分析/);
  assert.match(html, /開啟全資產 CSV/);
  assert.match(html, /站內持倉批次日期/);
});
