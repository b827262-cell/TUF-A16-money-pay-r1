import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({
  appType: "custom",
  configFile: false,
  root,
  resolve: { alias: { "@": root } },
  server: { middlewareMode: true },
});

after(async () => {
  await vite.close();
});

async function readCssTree(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const contents = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return readCssTree(entryPath);
      }
      return entry.name.endsWith(".css") ? readFile(entryPath, "utf8") : "";
    }),
  );
  return contents.join("\n");
}

test("emits portfolio chart and analysis navigation styles", async () => {
  const css = await readCssTree(path.join(root, "dist"));
  assert.match(css, /\.cost-chart-card/);
  assert.match(css, /\.cost-pie/);
  assert.match(css, /\.a-segments/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test("forwards progress semantics to the primitive", async () => {
  const { Progress } = await vite.ssrLoadModule("/components/ui/progress.tsx");
  const html = renderToStaticMarkup(React.createElement(Progress, { value: 37 }));

  assert.match(html, /aria-valuenow="37"/);
  assert.match(html, /aria-valuetext="37%"/);
  assert.match(html, /data-state="loading"/);
});

test("renders accessible portfolio pie charts with actual cost shares", async () => {
  const { PortfolioCostCharts } = await vite.ssrLoadModule("/components/portfolio-cost-charts.tsx");
  const html=renderToStaticMarkup(React.createElement(PortfolioCostCharts,{positions:[{assetName:"Sample ETF",assetType:"ETF",assetCategory:"etf_stock",riskRewardLevel:null,costBasisTwd:100}],totalCostBasisTwd:100}));
  assert.match(html,/依分類的成本占比圓餅圖/);
  assert.match(html,/100\.00%/);
});

test("renders an empty portfolio chart without invalid percentages", async () => {
  const { PortfolioCostCharts } = await vite.ssrLoadModule("/components/portfolio-cost-charts.tsx");
  const html=renderToStaticMarkup(React.createElement(PortfolioCostCharts,{positions:[],totalCostBasisTwd:0}));
  assert.match(html,/cost-chart-empty/);
  assert.doesNotMatch(html,/NaN|Infinity/);
});
