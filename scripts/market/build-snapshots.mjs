#!/usr/bin/env node
// V19：全球行情本機快照產生器。
// 輸入：根目錄 R2 採集器（scripts/market/sync.py 不帶 --url）印出的 JSONL，
//       或使用者提供的同契約 JSONL。輸出：--out-dir 下 v17/ 三個固定鍵快照 {rows:[...]}，
//       可直接被 lib/market-readonly.ts 的 readSnapshot 與 MCP 讀取。
// 僅用 Node 標準庫；不發布、不寫 DB、不碰 dist；輸出目錄必須是新目錄，防止混入舊資料。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const TARGET_DATASETS = ["market_quotes", "institutional_cash_flows", "institutional_futures"];
// 收盤序列：八地指數＋美台 VIX。未知序列一律拒收（缺項保持缺項，不以雜列充數）。
export const QUOTE_SERIES = ["TAIEX", "N225", "KOSPI", "SSE", "HSI", "SPX", "IXIC", "DJI", "VIX", "TAVIX"];
export const QUOTE_SERIES_SET = new Set([...QUOTE_SERIES, "TX_FRONT"]);

// 身份鍵對齊 R2 D1 的 revision unique 索引；同鍵不同內容＝衝突，同鍵同內容＝重跑（折疊）。
export const IDENTITY_KEYS = {
  market_quotes: ["trade_date", "scope", "symbol", "session", "source"],
  institutional_cash_flows: ["trade_date", "scope", "investor_type", "source"],
  institutional_futures: ["trade_date", "scope", "investor_type", "product_code", "source"],
};

// 輸出只保留資料集定義欄位、出處與 payload_hash；任意本機附加欄位不隨快照外流。
const COMMON_FIELDS = ["dataset", "trade_date", "source", "source_url", "source_version", "fetched_at", "verification_status"];
const OUTPUT_FIELDS = {
  market_quotes: [...COMMON_FIELDS, "scope", "symbol", "session", "price", "change_pct", "quote_time", "quote_delivery", "delay_minutes"],
  institutional_cash_flows: [...COMMON_FIELDS, "scope", "investor_type", "buy_twd", "sell_twd", "net_twd"],
  institutional_futures: [...COMMON_FIELDS, "scope", "investor_type", "product_code", "long_oi", "short_oi", "net_oi"],
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
// 非空擷取時間須帶時區（Z 或 ±HH:MM）且可解析，避免 "yesterday" 這類模糊值。
const ISO_DATETIME_TZ = /^(\d{4}-\d{2}-\d{2})[Tt ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?([Zz]|[+-]\d{2}:\d{2})$/;
const SESSIONS = new Set(["intraday", "close", "night"]);
const TARGET_SET = new Set(TARGET_DATASETS);

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);
const isCount = (v) => isNumber(v) && Number.isInteger(v) && v >= 0;
const isText = (v) => typeof v === "string" && v.trim().length > 0;

/** 與 lib/market-readonly.ts isValidIsoDate 相同的真日曆檢查。 */
export function isValidIsoDate(value) {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

/** 非空 URL 只容許 HTTP(S)，拒收 file:／javascript: 等其他 scheme。 */
export function isHttpUrl(value) {
  if (!isText(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** 非空時間須為帶時區且可解析的 ISO datetime；回傳解析後的毫秒或 null（表示未提供）。 */
export function parseFetchedAt(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const match = ISO_DATETIME_TZ.exec(value.trim());
  if (!match) return undefined;
  if (!isValidIsoDate(match[1])) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function decode(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString("utf16le");
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return buffer.toString("utf8");
}

export function* readJsonl(text, label) {
  const lines = text.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      yield { lineNo: i + 1, label, value: JSON.parse(line) };
    } catch {
      yield { lineNo: i + 1, label, value: undefined, parseError: true };
    }
  }
}

/** 鏡像 readSnapshot 的驗證並保證「接受即可用」：缺 change_pct 會在此正規化為 null。 */
export function validateRow(raw) {
  if (!isObject(raw)) return "不是 JSON 物件";
  const dataset = raw.dataset;
  if (typeof dataset !== "string" || !TARGET_SET.has(dataset)) return "不支援的 dataset";
  if (!isValidIsoDate(raw.trade_date)) return "trade_date 須為真實日曆的 YYYY-MM-DD";
  if (!isText(raw.source)) return "缺非空 source";
  if (raw.verification_status !== "verified") return "verification_status 須為 verified";
  if (raw.source_url !== undefined && raw.source_url !== null && !isHttpUrl(raw.source_url)) return "source_url 非空時須為 HTTP(S) URL";
  if (!isOptionalText(raw.source_version)) return "source_version 須為文字或 null";
  if (parseFetchedAt(raw.fetched_at) === undefined) return "fetched_at 非空時須為帶時區且可解析的 ISO 時間";
  if (!isText(raw.scope)) return "缺非空 scope，無法保留出處與時區語意";
  if (dataset === "market_quotes") {
    if (!isText(raw.symbol)) return "缺非空 symbol";
    if (!QUOTE_SERIES_SET.has(raw.symbol)) return `symbol 僅接受 ${[...QUOTE_SERIES_SET].join("、")}`;
    if (typeof raw.session !== "string" || !SESSIONS.has(raw.session)) return "session 須為 intraday／close／night";
    if (!isNumber(raw.price) || raw.price < 0) return "price 須為有限非負數";
    if (raw.change_pct !== undefined && raw.change_pct !== null && !isNumber(raw.change_pct)) return "change_pct 須為數字或 null";
    if (!isOptionalText(raw.quote_time)) return "quote_time 須為文字或 null";
    if (raw.quote_delivery != null && !["real_time", "delayed"].includes(raw.quote_delivery)) return "quote_delivery 無效";
    if (raw.delay_minutes != null && (!isNumber(raw.delay_minutes) || raw.delay_minutes <= 0)) return "delay_minutes 須為正數";
  }
  if (dataset === "institutional_cash_flows") {
    if (!isText(raw.investor_type)) return "缺非空 investor_type";
    if (!isNumber(raw.buy_twd)) return "buy_twd 須為數字";
    if (!isNumber(raw.sell_twd)) return "sell_twd 須為數字";
    if (!isNumber(raw.net_twd) || Math.abs(raw.net_twd - (raw.buy_twd - raw.sell_twd)) >= 1e-6) return "net_twd 須等於 buy_twd − sell_twd";
  }
  if (dataset === "institutional_futures") {
    if (!isText(raw.product_code)) return "缺非空 product_code";
    if (!isText(raw.investor_type)) return "缺非空 investor_type";
    if (!isCount(raw.long_oi)) return "long_oi 須為非負整數";
    if (!isCount(raw.short_oi)) return "short_oi 須為非負整數";
    if (!isNumber(raw.net_oi) || raw.net_oi !== raw.long_oi - raw.short_oi) return "net_oi 須等於 long_oi − short_oi";
  }
  return null;
}

const isOptionalText = (v) => v === undefined || v === null || isText(v);

/** 投影到輸出欄位（固定鍵序）：缺 change_pct/quote_time 等正規化為 null，附加欄位不外流。 */
export function projectRow(raw) {
  const projected = {};
  for (const field of OUTPUT_FIELDS[raw.dataset]) {
    const value = raw[field];
    projected[field] = value === undefined ? null : value;
  }
  // payload_hash：內容指紋（不含 fetched_at 與 hash 本身），供重跑去重與稽核。
  const content = Object.fromEntries(Object.entries(projected).filter(([field]) => field !== "fetched_at" && field !== "payload_hash"));
  projected.payload_hash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
  return projected;
}

const identityOf = (dataset, row) => JSON.stringify(IDENTITY_KEYS[dataset].map((key) => String(row[key])));

/** 回 {datasets, report}；datasets[dataset] 為排序後的合格列，report 明示缺件／衝突／壞列。 */
export function buildSnapshots(entries) {
  const report = { accepted: 0, skipped: [], duplicates: 0, conflicts: [], missingSeries: [] };
  const skippedByReason = new Map();
  const groups = new Map(); // dataset -> Map(identity -> {canonical, best, bestFetchedMs})

  for (const entry of entries) {
    if (entry.parseError) {
      const reason = `第 ${entry.lineNo} 行不是合法 JSON（${entry.label}）`;
      skippedByReason.set(reason, (skippedByReason.get(reason) ?? 0) + 1);
      continue;
    }
    const reason = validateRow(entry.value);
    if (reason) {
      skippedByReason.set(reason, (skippedByReason.get(reason) ?? 0) + 1);
      continue;
    }
    const dataset = entry.value.dataset;
    const row = projectRow(entry.value);
    const identity = identityOf(dataset, row);
    const byDataset = groups.get(dataset) ?? new Map();
    const group = byDataset.get(identity);
    // 重跑判定只看內容（已排除 fetched_at、hash、欄位順序）：實質相同即折疊，保留最新有效擷取時間。
    if (!group) {
      byDataset.set(identity, { canonical: row, fetchedMs: parseFetchedAt(row.fetched_at) ?? 0 });
    } else if (group.canonical.payload_hash === row.payload_hash) {
      report.duplicates += 1;
      const fetchedMs = parseFetchedAt(row.fetched_at) ?? 0;
      if (fetchedMs > group.fetchedMs) {
        group.canonical = row;
        group.fetchedMs = fetchedMs;
      }
    } else {
      // 同一身份而內容不同：來源互斥且未裁決，整組不輸出並明示。
      const existing = report.conflicts.find((conflict) => conflict.dataset === dataset && conflict.identity === identity);
      if (existing) existing.variants += 1;
      else report.conflicts.push({ dataset, identity, variants: 2 });
    }
    groups.set(dataset, byDataset);
    report.accepted += 1;
  }

  const datasets = {};
  const quotedSymbols = new Set();
  for (const dataset of TARGET_DATASETS) {
    const byDataset = groups.get(dataset) ?? new Map();
    const rows = [];
    for (const [identity, group] of byDataset) {
      if (report.conflicts.some((conflict) => conflict.dataset === dataset && conflict.identity === identity)) continue;
      rows.push(group.canonical);
    }
    rows.sort((a, b) => {
      if (a.trade_date !== b.trade_date) return a.trade_date < b.trade_date ? 1 : -1; // 日期新到舊。
      const ai = identityOf(dataset, a);
      const bi = identityOf(dataset, b);
      return ai < bi ? -1 : ai > bi ? 1 : 0; // 碼點序，避免 locale 差異。
    });
    if (dataset === "market_quotes") for (const row of rows) quotedSymbols.add(row.symbol);
    datasets[dataset] = rows;
  }
  report.missingSeries = QUOTE_SERIES.filter((symbol) => !quotedSymbols.has(symbol));
  report.skipped = [...skippedByReason.entries()].map(([reason, count]) => ({ reason, count }));
  return { datasets, report };
}

/** 僅寫入新輸出目錄；目標檔已存在即拒絕，防止混入舊資料。 */
export function writeOutputs(outDir, datasets) {
  const root = resolve(outDir);
  if (existsSync(root)) {
    if (!statSync(root).isDirectory()) throw new Error(`--out-dir 不是目錄：${root}`);
    const existing = readdirSync(root);
    if (existing.length > 0) throw new Error(`輸出目錄非空（${existing.length} 個項目），請指定新的本機輸出目錄以免混入舊資料`);
  }
  const dir = join(root, "v17");
  mkdirSync(dir, { recursive: true });
  const files = {};
  for (const dataset of TARGET_DATASETS) {
    const file = join(dir, `${dataset}.json`);
    writeFileSync(file, `${JSON.stringify({ rows: datasets[dataset] }, null, 2)}\n`);
    files[dataset] = file;
  }
  return files;
}

function parseArgs(argv) {
  const inputs = [];
  let outDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--input") inputs.push(argv[++i]);
    else if (arg === "--out-dir") outDir = argv[++i];
    else if (arg === "--help" || arg === "-h") return { help: true };
    else if (!arg.startsWith("--")) inputs.push(arg);
    else throw new Error(`未知參數：${arg}`);
  }
  return { inputs, outDir };
}

export function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(String(error.message));
    return 2;
  }
  if (args.help) {
    console.error("用法：node scripts/market/build-snapshots.mjs --input <collector.jsonl> [...] --out-dir <新的本機輸出目錄>");
    return 2;
  }
  if (!args.outDir) {
    console.error("必須以 --out-dir 指定新的本機輸出目錄；本工具不內建發布、不寫 DB");
    return 2;
  }
  if (!args.inputs || args.inputs.length === 0) {
    console.error("至少需要一個 --input JSONL（根採集器 sync.py 不帶 --url 的輸出即符合契約）");
    return 2;
  }
  const entries = [];
  for (const input of args.inputs) {
    if (!existsSync(input)) {
      console.error(`找不到輸入檔：${input}`);
      return 2;
    }
    entries.push(...readJsonl(decode(readFileSync(input)), input));
  }
  const { datasets, report } = buildSnapshots(entries);
  let files;
  try {
    files = writeOutputs(args.outDir, datasets);
  } catch (error) {
    console.error(`輸出被拒：${error.message}`);
    return 2;
  }
  console.error(JSON.stringify({ ...report, files }, null, 2));
  // 衝突代表來源互斥且未裁決，以非零結束提醒操作者查核；缺件與壞列已在報告明示。
  return report.conflicts.length > 0 ? 1 : 0;
}

if (process.argv[1] && process.argv[1].endsWith("build-snapshots.mjs")) {
  process.exitCode = main();
}
