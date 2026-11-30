// V23 RC：季度獲利正反測試。全部使用合成快照與 mock R2，不連網路、不碰 DB、無寫入。
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

// cloudflare:workers 只在部署時存在；測試以空 env 取代，模組才能被載入。
const stubWorkers = {
  name: "stub-cloudflare-workers",
  enforce: "pre",
  resolveId(id) {
    return id === "cloudflare:workers" ? "\0cloudflare-workers" : null;
  },
  load(id) {
    return id === "\0cloudflare-workers" ? "export const env = {};" : null;
  },
};

const vite = await createServer({
  appType: "custom",
  configFile: false,
  root,
  resolve: { alias: { "@": root } },
  plugins: [stubWorkers],
  server: { middlewareMode: true },
  logLevel: "silent",
});
after(() => vite.close());

const { readSnapshot, isValidIsoDate, quarterSpanDays, SNAPSHOT_KEYS } = await vite.ssrLoadModule("/lib/market-readonly.ts");
const { GET, handleMarketEarnings, queryQuarterlyEarnings } = await vite.ssrLoadModule("/app/api/market/earnings/route.ts");

const SNAPSHOT_KEY = "v23/quarterly_earnings.json";
assert.ok(SNAPSHOT_KEYS.includes(SNAPSHOT_KEY), "v23/quarterly_earnings.json 必須在唯讀白名單內");

// ---- 合成資料 ----
const SEC_URL = "https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/aapl-20260627.htm";
const base = {
  dataset: "quarterly_earnings",
  source: "SEC EDGAR",
  source_url: SEC_URL,
  source_version: "synth-v1",
  fetched_at: "2026-09-01T00:00:00.000+00:00",
  verification_status: "verified",
};
const qRow = (over = {}) => {
  const row = {
    ...base,
    symbol: "AAPL",
    fiscal_year: 2026,
    fiscal_quarter: 3,
    period_kind: "quarter",
    period_start: "2026-03-29",
    period_end: "2026-06-27",
    filing_date: "2026-08-01",
    net_income: 21474836480,
    diluted_eps: 1.42,
    currency: "USD",
    ...over,
  };
  return { ...row, trade_date: row.period_end };
};
const q3 = qRow();
const q2 = qRow({ fiscal_quarter: 2, period_start: "2025-12-29", period_end: "2026-03-28", filing_date: "2026-05-02", net_income: 19800000000, diluted_eps: 1.31 });
const bucketOf = (rows) => ({ get: async (key) => (key === SNAPSHOT_KEY ? { text: async () => JSON.stringify({ rows }) } : null) });

// 無寫入證據：只允許 get 的記錄型 bucket；其餘方法（put/delete/…）一律爆炸。
const writeGuard = (rows) => {
  const calls = [];
  const target = { get: async (key) => { calls.push(`get:${key}`); return key === SNAPSHOT_KEY ? { text: async () => JSON.stringify({ rows }) } : null; } };
  return { calls, bucket: new Proxy(target, { get: (t, prop) => { if (prop !== "get" && typeof prop === "string") calls.push(`forbidden:${prop}`); return t[prop]; } }) };
};

// ---- 讀取層：正例 ----
test("白名單內唯讀讀取：合格單季列全收，欄位完整且幣別逐列保留", async () => {
  const read = await readSnapshot(bucketOf([q3, q2]), SNAPSHOT_KEY);
  assert.equal(read.status, "ok");
  assert.equal(read.dataset, "quarterly_earnings");
  assert.equal(read.rows.length, 2);
  assert.equal(read.skipped, 0);
  assert.equal(read.rows[0].symbol, "AAPL");
  assert.equal(read.rows[0].currency, "USD");
  assert.equal(isValidIsoDate(read.rows[0].filing_date), true);
});

// ---- 讀取層：反例（拒全年／YTD、拒缺值、拒錯誤期間）----
test("全年與 YTD 累計、缺值列一律拒收並計數，不冒充單季、不猜缺值", async () => {
  const rows = [
    qRow({ period_kind: "full_year", period_start: "2025-09-29", period_end: "2026-09-26" }), // 全年
    qRow({ fiscal_quarter: 2, period_kind: "quarter", period_start: "2026-01-01", period_end: "2026-06-27" }), // 半年 YTD 冒充單季（跨度 177 天）
    qRow({ fiscal_quarter: 1, period_start: "2025-12-29", period_end: "2026-03-28", diluted_eps: null }), // 缺 EPS
    qRow({ fiscal_quarter: 1, period_start: "2025-12-29", period_end: "2026-03-28", net_income: undefined }), // 缺淨利
    qRow({ filing_date: "2026-06-25" }), // 不可在會計期結束前申報完整季度
    q3,
  ];
  const read = await readSnapshot(bucketOf(rows), SNAPSHOT_KEY);
  assert.equal(read.status, "ok", "合格列不受壞列影響");
  assert.equal(read.rows.length, 1);
  assert.equal(read.skipped, 5);
});

test("單季跨度檢查：13 週合格，半年與全年不合格", () => {
  assert.ok(quarterSpanDays("2026-03-29", "2026-06-27") !== null);
  assert.equal(quarterSpanDays("2026-01-01", "2026-06-27"), null);
  assert.equal(quarterSpanDays("2025-09-29", "2026-09-26"), null);
  assert.equal(quarterSpanDays("2026-02-30", "2026-06-27"), null, "不存在於日曆的日期直接拒收");
});

// ---- 查詢層：精確標的＋截止日 ----
test("精確標的查詢：代碼需精確符合，新到舊排序，同季多申報版本全列", async () => {
  const amendment = qRow({ filing_date: "2026-08-20" }); // 10-Q/A 修正版，同一季
  const result = await queryQuarterlyEarnings({ symbol: "AAPL", asOf: null }, bucketOf([q2, q3, amendment]));
  assert.equal(result.status, "ok");
  assert.equal(result.count, 3);
  assert.deepEqual(result.rows.map((r) => [r.period_end, r.filing_date]).filter(([, f]) => f >= "2026-08-01"), [
    ["2026-06-27", "2026-08-20"],
    ["2026-06-27", "2026-08-01"],
  ], "同季版本依申報日新到舊，不自行挑選");
  assert.deepEqual(result.rows.at(-1).period_end, "2026-03-28");
  const typo = await queryQuarterlyEarnings({ symbol: "APPL", asOf: null }, bucketOf([q3]));
  assert.equal(typo.status, "unavailable", "精確匹配：拼錯的標的明示 unavailable，不猜近似值");
  assert.ok(typo.reason.length > 0);
});

test("截止日語意：filing_date 晚於 as_of 的申報不可見，當日申報可見", async () => {
  const amendment = qRow({ filing_date: "2026-08-20" });
  const before = await queryQuarterlyEarnings({ symbol: "AAPL", asOf: "2026-08-19" }, bucketOf([q3, amendment]));
  assert.equal(before.status, "ok");
  assert.equal(before.count, 1, "截止日前只看得到 08-01 的原始申報");
  assert.equal(before.rows[0].filing_date, "2026-08-01");
  assert.equal(before.asOf, "2026-08-19");
  const on = await queryQuarterlyEarnings({ symbol: "AAPL", asOf: "2026-08-20" }, bucketOf([q3, amendment]));
  assert.equal(on.count, 2, "截止當日申報即可見");
  const early = await queryQuarterlyEarnings({ symbol: "AAPL", asOf: "2026-07-31" }, bucketOf([q3]));
  assert.equal(early.status, "unavailable", "財報申報前查詢明示 unavailable");
});

test("幣別不混：兩幣別並列、各自聲明、不加總不轉換", async () => {
  const tw = qRow({ symbol: "2330", currency: "TWD", net_income: 374600000000, diluted_eps: 14.45 });
  const result = await queryQuarterlyEarnings({ symbol: "2330", asOf: null }, bucketOf([tw, qRow({ symbol: "2330", currency: "usd", net_income: 1, diluted_eps: 1 })]));
  assert.equal(result.status, "ok", "小寫幣別列在讀取層即被拒收（不猜測大小寫）");
  assert.equal(result.count, 1);
  assert.deepEqual(result.currencies, ["TWD"]);
});

// ---- 端點層：參數驗證與回應契約 ----
const requestOf = (query) => new Request(`http://localhost/api/market/earnings${query}`);

test("端點：未知、重複或缺漏參數一律 400；可用時以 handleMarketEarnings 注入 mock bucket", async () => {
  for (const query of ["", "?symbol=AAPL&symbol=AAPL", "?symbol=AAPL&as_of=2026-08-01&date=2026-08-01", "?symbol=AAPL&as_of=2026-13-01", "?symbol="]) {
    const response = await handleMarketEarnings(requestOf(query), bucketOf([q3]));
    assert.equal(response.status, 400, query || "(無參數)");
    const body = await response.json();
    assert.ok(body.error.length > 0);
  }
  const ok = await handleMarketEarnings(requestOf("?symbol=AAPL&as_of=2026-08-01"), bucketOf([q3]));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Cache-Control"), "no-store");
  const body = await ok.json();
  assert.equal(body.status, "ok");
  assert.equal(body.symbol, "AAPL");
  assert.equal(body.rows[0].source_url, SEC_URL, "官方申報連結逐列保留");
  assert.equal(body.limits.singleQuarterOnly, true);
});

test("無資料與快照缺漏明示 unavailable；路由 GET 於未設定 bucket 時不崩潰", async () => {
  const noRows = await queryQuarterlyEarnings({ symbol: "AAPL", asOf: null }, bucketOf([]));
  assert.equal(noRows.status, "unavailable");
  assert.equal(noRows.count, 0);
  assert.deepEqual(noRows.rows, []);
  const wrongKey = await readSnapshot(bucketOf([q3]), "v99/secret.json");
  assert.equal(wrongKey.status, "unavailable");
  assert.match(wrongKey.reason, /白名單/);
  const response = await GET(requestOf("?symbol=AAPL"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status === "unavailable" || body.status === "ok", true);
});

// ---- 無寫入證據 ----
test("無寫入證據：讀取鏈只呼叫 bucket.get，快照列凍結後內容不變", async () => {
  const frozen = JSON.parse(JSON.stringify([q3, q2]));
  const deepFreeze = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
  };
  deepFreeze(frozen);
  const guard = writeGuard(frozen);
  const read = await readSnapshot(guard.bucket, SNAPSHOT_KEY);
  const result = await queryQuarterlyEarnings({ symbol: "AAPL", asOf: null }, guard.bucket);
  assert.equal(read.status, "ok");
  assert.equal(result.status, "ok");
  assert.ok(guard.calls.length >= 2);
  assert.ok(guard.calls.every((call) => call.startsWith("get:")), `只允許 get，實際：${guard.calls.join("、")}`);
  assert.deepEqual(frozen, JSON.parse(JSON.stringify([q3, q2])), "凍結的快照列在讀取後逐位元組不變（無寫入）");
  assert.ok(Object.isFrozen(frozen[0]));
});
