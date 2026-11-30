import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const { buildSnapshots, main, QUOTE_SERIES, validateRow, isValidIsoDate, readJsonl, isHttpUrl, parseFetchedAt, projectRow } = await import(new URL("../scripts/market/build-snapshots.mjs", import.meta.url));
const entriesOf = (rows) => [...readJsonl(rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n"), "synth")];

const vite = await createServer({ appType: "custom", configFile: false, root, resolve: { alias: { "@": root } }, server: { middlewareMode: true }, logLevel: "silent" });
after(() => vite.close());

const workdirs = [];
const freshDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "market-feed-"));
  workdirs.push(dir);
  return dir;
};
const jsonlFile = (dir, name, rows, encoding = "utf8") => {
  const text = rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\r\n") + "\r\n";
  const file = join(dir, name);
  if (encoding === "utf16le") writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
  else writeFileSync(file, text);
  return file;
};

const base = (over = {}) => ({
  trade_date: "2026-11-27", source: "SYNTH", source_url: "https://example.invalid/q", source_version: "v1",
  fetched_at: "2026-11-30T00:00:00.000+00:00", verification_status: "verified", ...over,
});
const quote = (symbol, over = {}) => base({
  dataset: "market_quotes", scope: symbol === "VIX" ? "cboe_vix_daily_close" : symbol === "TAVIX" ? "taiwan_vix_daily_close" : `${symbol.toLowerCase()}_close`,
  symbol, session: "close", price: 100, change_pct: 0.5, quote_time: null, ...over,
});
const cash = (over = {}) => base({
  dataset: "institutional_cash_flows", scope: "twse_bfi82u_block_fx", investor_type: "foreign_institutional",
  buy_twd: 1000, sell_twd: 400, net_twd: 600, ...over,
});
const future = (over = {}) => base({
  dataset: "institutional_futures", scope: "taifex_foreign_tx_all_contract_months", investor_type: "foreign_institutional",
  product_code: "TX", long_oi: 300, short_oi: 100, net_oi: 200, ...over,
});

test("真日曆檢查與逐欄驗證（鏡像 market-readonly 契約）", () => {
  assert.equal(isValidIsoDate("2026-11-30"), true);
  assert.equal(isValidIsoDate("2026-02-30"), false);
  assert.equal(validateRow(quote("TAIEX")), null);
  assert.match(validateRow(quote("TAIEX", { price: -1 })), /price/);
  assert.match(validateRow(quote("TAIEX", { session: "nonsense" })), /session/);
  assert.match(validateRow(quote("ABC")), /symbol 僅接受/);
  assert.match(validateRow(quote("TAIEX", { verification_status: "claimed" })), /verified/);
  assert.match(validateRow(quote("TAIEX", { source: "" })), /source/);
  assert.match(validateRow(cash({ net_twd: 999 })), /net_twd/);
  assert.match(validateRow(future({ net_oi: 500 })), /net_oi/);
  assert.match(validateRow([1, 2]), /不是 JSON 物件/);
  assert.match(validateRow({ ...quote("TAIEX"), dataset: "etf_constituents" }), /不支援的 dataset/);
});

test("多市場排序與出處、時區語意保留；缺件市場明示、不虛造假日列", () => {
  const input = [
    quote("TAIEX", { trade_date: "2026-11-26", price: 98 }),
    quote("TAIEX", { trade_date: "2026-11-27", price: 100, scope: "twse_taiex_close", source: "TWSE", source_url: "https://www.twse.com.tw/" }),
    quote("VIX", { trade_date: "2026-11-27", price: 26.8, change_pct: -5.2668 }),
    quote("TAVIX", { trade_date: "2026-11-27", price: 21.4 }),
    quote("N225", { trade_date: "2026-11-27", price: 50000, source: "SYNTH-JP" }),
    quote("SPX", { trade_date: "2026-11-27", price: 6800, source: "SYNTH-US" }),
    cash(),
    cash({ trade_date: "2026-11-26" }),
    future(),
  ];
  const { datasets, report } = buildSnapshots(entriesOf(input));
  const quotes = datasets.market_quotes;
  assert.deepEqual(quotes.map((row) => [row.symbol, row.trade_date]), [
    ["VIX", "2026-11-27"], ["N225", "2026-11-27"], ["SPX", "2026-11-27"], ["TAVIX", "2026-11-27"], ["TAIEX", "2026-11-27"], ["TAIEX", "2026-11-26"],
  ], "同日依身份鍵碼點序、日期新到舊");
  assert.equal(quotes.find((row) => row.symbol === "TAIEX" && row.trade_date === "2026-11-27").source, "TWSE");
  assert.equal(quotes.find((row) => row.symbol === "VIX").scope, "cboe_vix_daily_close");
  assert.equal(quotes.find((row) => row.symbol === "TAVIX").scope, "taiwan_vix_daily_close");
  assert.deepEqual(datasets.institutional_cash_flows.map((row) => row.trade_date), ["2026-11-27", "2026-11-26"]);
  assert.equal(datasets.institutional_futures.length, 1);
  assert.deepEqual(report.missingSeries, ["KOSPI", "SSE", "HSI", "IXIC", "DJI"], "未授權或未提供的市場保持缺項");
  assert.equal(report.accepted, input.length);
  assert.equal(report.skipped.length, 0);
  assert.ok(!quotes.some((row) => row.trade_date === "2026-11-28" || row.trade_date === "2026-11-29"), "不虛造週末列");
});

test("壞列逐類拒收並計數，合格列不受影響", () => {
  const input = [
    quote("TAIEX"),
    "{not json",
    "[1,2,3]",
    quote("TAIEX", { price: -1 }),
    quote("TAIEX", { session: "nonsense" }),
    quote("TAIEX", { verification_status: "claimed" }),
    cash({ net_twd: 1 }),
    future({ net_oi: 7 }),
  ];
  const { datasets, report } = buildSnapshots(entriesOf(input));
  assert.equal(report.accepted, 1);
  assert.equal(datasets.market_quotes.length, 1);
  assert.equal(datasets.institutional_cash_flows.length, 0);
  assert.equal(datasets.institutional_futures.length, 0);
  const reasons = report.skipped.map((entry) => entry.reason).join("\n");
  assert.match(reasons, /不是合法 JSON/);
  assert.match(reasons, /不是 JSON 物件/);
  assert.match(reasons, /price/);
  assert.match(reasons, /session/);
  assert.match(reasons, /verified/);
  assert.match(reasons, /net_twd/);
  assert.match(reasons, /net_oi/);
  assert.deepEqual(report.missingSeries, QUOTE_SERIES.filter((symbol) => symbol !== "TAIEX"));
});

test("同鍵同內容折疊為重複；同鍵不同內容為衝突，整組不輸出", () => {
  const same = quote("TAIEX");
  const conflicting = [quote("VIX", { price: 26.8 }), quote("VIX", { price: 27.1 })];
  const { datasets, report } = buildSnapshots(
    [same, JSON.parse(JSON.stringify(same)), ...conflicting].map((value, lineNo) => ({ lineNo, label: "synth", value })),
  );
  assert.equal(report.duplicates, 1);
  assert.equal(datasets.market_quotes.filter((row) => row.symbol === "TAIEX").length, 1);
  assert.equal(datasets.market_quotes.filter((row) => row.symbol === "VIX").length, 0, "衝突組整組排除");
  assert.deepEqual(report.conflicts, [{ dataset: "market_quotes", identity: JSON.stringify(["2026-11-27", "cboe_vix_daily_close", "VIX", "close", "SYNTH"]), variants: 2 }]);
  assert.ok(report.missingSeries.includes("VIX"), "衝突後該序列視同缺件");
});

test("CLI 端到端：新輸出目錄寫入、拒絕非空目錄、UTF-16 輸入可用、exit code 反映衝突", async () => {
  const dir = freshDir();
  const input = jsonlFile(dir, "obs.jsonl", [quote("TAIEX"), cash(), future()]);
  const outA = join(dir, "out-a");

  const code = main(["--input", input, "--out-dir", outA]);
  assert.equal(code, 0);
  const v17 = join(outA, "v17");
  assert.deepEqual(readdirSync(v17).sort(), ["institutional_cash_flows.json", "institutional_futures.json", "market_quotes.json"]);
  assert.deepEqual(JSON.parse(readFileSync(join(v17, "market_quotes.json"), "utf8")).rows.length, 1);

  // 非空輸出目錄必須拒絕：防止混入舊資料；不覆寫既有檔。
  const codeReject = main(["--input", input, "--out-dir", outA]);
  assert.equal(codeReject, 2);

  // UTF-16LE（含 BOM）輸入可解碼；衝突使 exit code 為 1。
  const conflictFile = jsonlFile(dir, "conflict-utf16.jsonl", [quote("VIX", { price: 26.8 }), quote("VIX", { price: 27.1 })], "utf16le");
  const outB = join(dir, "out-b");
  const codeConflict = main(["--input", conflictFile, "--out-dir", outB]);
  assert.equal(codeConflict, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(outB, "v17", "market_quotes.json"), "utf8")).rows, []);

  // 缺 --out-dir 或 --input 為用法錯誤（exit 2）。
  assert.equal(main(["--input", input]), 2);
  assert.equal(main(["--out-dir", join(dir, "out-c")]), 2);
});

test("產物可直接被現有 readSnapshot／MCP 讀取", async () => {
  const dir = freshDir();
  const input = jsonlFile(dir, "obs.jsonl", [
    quote("TAIEX"), quote("VIX"), quote("TAVIX"),
    cash(), future(),
  ]);
  const outDir = join(dir, "out");
  assert.equal(main(["--input", input, "--out-dir", outDir]), 0);

  const { readSnapshot, SNAPSHOT_KEYS } = await vite.ssrLoadModule("/lib/market-readonly.ts");
  const bucket = {
    get: async (key) => {
      const file = join(outDir, key);
      if (!existsSync(file)) return null;
      return { text: async () => readFileSync(file, "utf8") };
    },
  };
  const reads = await Promise.all(SNAPSHOT_KEYS.map((key) => readSnapshot(bucket, key)));
  const [quotes, cashFlow, futures] = reads;
  assert.equal(quotes.status, "ok");
  assert.equal(quotes.rows.length, 3);
  assert.equal(cashFlow.status, "ok");
  assert.equal(cashFlow.rows.length, 1);
  assert.equal(futures.status, "ok");
  assert.equal(futures.rows.length, 1);
  assert.equal(reads.filter((read) => read.status === "ok").length, 3, "ETF／總經鍵不在本工具範圍，其餘全數可讀");

  const { callMarketTool } = await vite.ssrLoadModule("/lib/market-mcp.ts");
  const vix = await callMarketTool("get_vix_indices", {}, bucket);
  assert.equal(vix.ok, true);
  assert.equal(JSON.parse(JSON.stringify(vix.value)).rows.length, 2, "VIX／TAVIX 分列可查");
});

test("來源欄位契約：file:// 與無時區時間拒收；缺 change_pct 正規化為 null 且 reader 可用", () => {
  assert.equal(isHttpUrl("https://www.twse.com.tw/"), true);
  assert.equal(isHttpUrl("http://example.invalid/a"), true);
  assert.equal(isHttpUrl("file:///C:/temp/x.json"), false);
  assert.equal(isHttpUrl("javascript:void(0)"), false);
  assert.equal(isHttpUrl("not a url"), false);
  assert.equal(parseFetchedAt("2026-11-27T17:35:55.105+00:00"), Date.parse("2026-11-27T17:35:55.105+00:00"));
  assert.equal(parseFetchedAt("2026-11-27T17:35:55Z"), Date.parse("2026-11-27T17:35:55Z"));
  assert.equal(parseFetchedAt("yesterday"), undefined);
  assert.equal(parseFetchedAt("2026-11-27T17:35:55"), undefined, "無時區者拒收");
  assert.equal(parseFetchedAt("2026-02-30T00:00:00Z"), undefined, "假日期拒收");
  assert.equal(parseFetchedAt(null), null);

  const noChange = { ...quote("TAIEX") };
  delete noChange.change_pct;
  assert.equal(validateRow(noChange), null, "缺 change_pct 可接受並正規化");
  const projected = projectRow(noChange);
  assert.equal(projected.change_pct, null);
  assert.equal(validateRow(projected), null, "正規化後仍符合 reader 契約");
  assert.ok(projected.payload_hash, "輸出附 payload_hash");
  assert.deepEqual(Object.keys(projected), [
    "dataset", "trade_date", "source", "source_url", "source_version", "fetched_at", "verification_status",
    "scope", "symbol", "session", "price", "change_pct", "quote_time", "quote_delivery", "delay_minutes", "payload_hash",
  ], "輸出僅保留資料集定義欄位與 payload_hash");
  const extra = projectRow({ ...quote("TAIEX"), local_note: "僅本機暫存", debug_flag: true });
  assert.equal("local_note" in extra, false, "本機附加欄位不得混入輸出");
});

test("重跑容忍：欄位順序與擷取時間不造成衝突，保留最新有效擷取時間；同身份不同值仍拒", () => {
  const original = quote("TAIEX", { fetched_at: "2026-11-30T07:00:00.000+00:00" });
  const reordered = {};
  for (const key of Object.keys(original).reverse()) reordered[key] = original[key];
  const rerunLater = quote("TAIEX", { fetched_at: "2026-11-30T08:30:00.000+00:00" });
  const rerunEarlier = quote("TAIEX", { fetched_at: "2026-11-30T06:00:00.000+00:00" });
  const different = quote("TAIEX", { price: 999, fetched_at: "2026-11-30T09:00:00.000+00:00" });

  const entries = entriesOf([original, reordered, rerunEarlier, rerunLater]);
  const { datasets, report } = buildSnapshots(entries);
  assert.equal(report.accepted, 4);
  assert.equal(report.duplicates, 3, "欄位順序與擷取時間差異視為重跑");
  assert.deepEqual(report.conflicts, []);
  const kept = datasets.market_quotes[0];
  assert.equal(kept.fetched_at, "2026-11-30T08:30:00.000+00:00", "保留最新有效擷取時間");

  const conflict = buildSnapshots(entriesOf([original, different]));
  assert.equal(conflict.report.conflicts.length, 1, "同一身份而數值不同仍為衝突");
  assert.equal(conflict.datasets.market_quotes.length, 0);
});

test("22 筆合成樣本可重跑打包且零衝突（涵蓋三 dataset 與 change_pct 缺漏）", async () => {
  // 不依賴 git-ignored 的官方樣本檔（pm-v19-official/rollup.jsonl 由 PM 外層 runner 另行驗證）。
  const noChangePct = quote("TAVIX", { trade_date: "2026-11-26" });
  delete noChangePct.change_pct;
  const rows = [
    quote("TAIEX", { trade_date: "2026-11-27" }),
    quote("TAIEX", { trade_date: "2026-11-26" }),
    quote("TAVIX", { trade_date: "2026-11-27" }),
    noChangePct,
    quote("VIX", { trade_date: "2026-11-27" }),
    quote("VIX", { trade_date: "2026-11-26" }),
    ...[0, 1, 2, 3, 4].map((i) => cash({ trade_date: `2026-11-2${i}` })),
    ...[0, 1, 2, 3, 4].map((i) => cash({ trade_date: `2026-11-2${i}`, investor_type: "investment_trust" })),
    ...[0, 1, 2, 3, 4, 5].map((i) => future({ trade_date: `2026-11-2${i}` })),
  ];
  const dir = freshDir();
  const input = jsonlFile(dir, "synthetic-22.jsonl", rows);
  const out = join(dir, "out");
  assert.equal(main(["--input", input, "--out-dir", out]), 0);
  const quotes = JSON.parse(readFileSync(join(out, "v17", "market_quotes.json"), "utf8")).rows;
  const cashFlow = JSON.parse(readFileSync(join(out, "v17", "institutional_cash_flows.json"), "utf8")).rows;
  const futures = JSON.parse(readFileSync(join(out, "v17", "institutional_futures.json"), "utf8")).rows;
  assert.equal(quotes.length + cashFlow.length + futures.length, 22);
  assert.equal(cashFlow.length, 10);
  assert.equal(futures.length, 6);
  const tavixNov26 = quotes.find((row) => row.symbol === "TAVIX" && row.trade_date === "2026-11-26");
  assert.equal(tavixNov26.change_pct, null, "缺 change_pct 輸出為 null");
  for (const row of [...quotes, ...cashFlow, ...futures]) assert.equal(validateRow(row), null, "每列皆符合 reader 契約");

  // 重跑同一輸入（不同檔名模擬重跑）：零衝突，輸出內容一致。
  const rerun = jsonlFile(dir, "synthetic-22-rerun.jsonl", readFileSync(input, "utf8").trim().split(/\r?\n/));
  const out2 = join(dir, "out2");
  assert.equal(main(["--input", rerun, "--out-dir", out2]), 0);
  assert.equal(
    readFileSync(join(out2, "v17", "market_quotes.json"), "utf8"),
    readFileSync(join(out, "v17", "market_quotes.json"), "utf8"),
  );
  assert.equal(
    readFileSync(join(out2, "v17", "institutional_cash_flows.json"), "utf8"),
    readFileSync(join(out, "v17", "institutional_cash_flows.json"), "utf8"),
  );
});

after(() => {
  for (const dir of workdirs) rmSync(dir, { recursive: true, force: true });
});
