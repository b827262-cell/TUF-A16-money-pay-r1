import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));

// route.ts 會 import cloudflare:workers；測試以空 env 取代，不連任何正式資源。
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

const S = await vite.ssrLoadModule("/lib/market-shortterm.ts");
const F = await vite.ssrLoadModule("/lib/market-freshness.ts");
const { handleMcp } = await vite.ssrLoadModule("/lib/site-mcp.ts");
const { buildMarketOverview } = await vite.ssrLoadModule("/app/api/market/overview/route.ts");

const quoteRow = (over = {}) => ({
  trade_date: "2026-11-27",
  source: "SYNTH",
  source_url: "https://example.invalid/q",
  source_version: "synth-v1",
  fetched_at: "2026-11-27T09:00:00.000Z",
  verification_status: "verified",
  dataset: "market_quotes",
  symbol: "TAIEX",
  scope: "synth_index_close",
  session: "close",
  price: 100,
  change_pct: 0.5,
  quote_time: null,
  ...over,
});

/** 同時具備 get 與 list 的假 R2；calls 記錄實際存取的鍵，用來證明歷史查詢不碰短期快取。 */
const bucketOf = ({ snapshots = {}, shortterm = {} } = {}) => {
  const calls = [];
  const store = { ...snapshots, ...shortterm };
  return {
    calls,
    get: async (key) => {
      calls.push({ op: "get", key });
      if (!(key in store)) return null;
      const value = store[key];
      return { text: async () => (typeof value === "string" ? value : JSON.stringify(value)) };
    },
    list: async ({ prefix }) => {
      calls.push({ op: "list", prefix });
      return { objects: Object.keys(shortterm).filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
    },
  };
};

const shortTermPayload = (rows, over = {}) => ({ rows, expires_at: "2026-12-04T05:30:00.000Z", ...over });
const KEY = "market/shortterm/market_quotes/2026-11-27T10:00:00.000Z-a1.json";

const db = { prepare() { throw new Error("行情工具不得查詢持倉 DB"); } };

const mcpCall = async (name, args, bucket, options = {}) => {
  const response = await handleMcp(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    db,
    bucket,
    options,
  );
  assert.equal(response.status, 200);
  const result = (await response.json()).result;
  assert.ok(!result.isError, JSON.stringify(result));
  return JSON.parse(result.content[0].text);
};

// ---- 契約與缺口 ----

test("缺 list 能力時退回受保護快照，不影響既有行為", async () => {
  const bucket = { get: async (key) => (key === "v17/market_quotes.json" ? { text: async () => JSON.stringify({ rows: [quoteRow()] }) } : null) };
  const read = await S.readShortTermLatest(bucket, "market_quotes", new Date("2026-11-27T06:00:00.000Z"));
  assert.equal(read.status, "unavailable");
  assert.match(read.reason, /不支援短期快取列舉/);
  const result = await mcpCall("get_market_indices", {}, bucket, { now: new Date("2026-11-27T06:00:00.000Z") });
  assert.equal(result.origin, "snapshot");
  assert.equal(result.count, 1);
});

test("短期快取缺 expires_at 或格式不合法 → 缺口，受保護不服務", async () => {
  const noExpiry = bucketOf({ shortterm: { [KEY]: { rows: [quoteRow()] } } });
  const a = await S.readShortTermLatest(noExpiry, "market_quotes", new Date("2026-11-27T06:00:00.000Z"));
  assert.equal(a.status, "unavailable");
  assert.match(a.reason, /缺口|expires_at/);

  const badExpiry = bucketOf({ shortterm: { [KEY]: shortTermPayload([quoteRow()], { expires_at: "2026-02-30T00:00:00.000Z" }) } });
  const b = await S.readShortTermLatest(badExpiry, "market_quotes", new Date("2026-11-27T06:00:00.000Z"));
  assert.equal(b.status, "unavailable");
});

test("逾期判定只比較 expires_at：quote_time 很舊仍服務、expires_at 已過即不服務", async () => {
  const now = new Date("2026-11-27T06:00:00.000Z");
  const staleQuoteFreshExpiry = bucketOf({
    shortterm: { [KEY]: shortTermPayload([quoteRow({ quote_time: "2020-01-02T13:30:00+08:00", price: 111 })]) },
  });
  const served = await S.readShortTermLatest(staleQuoteFreshExpiry, "market_quotes", now);
  assert.equal(served.status, "ok");
  assert.equal(served.rows[0].price, 111);

  const freshQuoteExpired = bucketOf({
    shortterm: { [KEY]: shortTermPayload([quoteRow({ quote_time: "2026-11-27T13:30:00+08:00" })], { expires_at: "2026-11-27T05:00:00.000Z" }) },
  });
  const dropped = await S.readShortTermLatest(freshQuoteExpired, "market_quotes", now);
  assert.equal(dropped.status, "unavailable");
  assert.match(dropped.reason, /超過保留期/);
});

test("邊界：now == expires_at 仍可服務，晚 1ms 才停用", async () => {
  const bucket = bucketOf({ shortterm: { [KEY]: shortTermPayload([quoteRow()]) } });
  const at = new Date("2026-12-04T05:30:00.000Z");
  assert.equal((await S.readShortTermLatest(bucket, "market_quotes", at)).status, "ok");
  assert.equal((await S.readShortTermLatest(bucket, "market_quotes", new Date(at.getTime() + 1))).status, "unavailable");
});

test("只收已驗證列；未驗證列被濾掉且不足以服務", async () => {
  const bucket = bucketOf({ shortterm: { [KEY]: shortTermPayload([quoteRow({ verification_status: "pending" })]) } });
  const read = await S.readShortTermLatest(bucket, "market_quotes", new Date("2026-11-27T06:00:00.000Z"));
  assert.equal(read.status, "unavailable");
});

// ---- 最新讀取路徑 ----

test("最新查詢合併短期快取，同序列同日短期優先，來源標 shortterm+snapshot", async () => {
  const bucket = bucketOf({
    snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ price: 100 }), quoteRow({ symbol: "SPX", price: 5000, session: "close" })] } },
    shortterm: { [KEY]: shortTermPayload([quoteRow({ price: 123.5 })]) },
  });
  const result = await mcpCall("get_market_indices", {}, bucket, { now: new Date("2026-11-27T06:00:00.000Z") });
  assert.equal(result.origin, "shortterm+snapshot");
  const taiex = result.rows.filter((row) => row.symbol === "TAIEX");
  assert.equal(taiex.length, 1, "同序列同日不得重複");
  assert.equal(taiex[0].price, 123.5, "短期快取優先");
  assert.equal(result.rows.some((row) => row.symbol === "SPX"), true, "受保護列仍保留");
});

test("短期快取逾期時完全不影響結果（退回受保護快照）", async () => {
  const bucket = bucketOf({
    snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ price: 100 })] } },
    shortterm: { [KEY]: shortTermPayload([quoteRow({ price: 999 })], { expires_at: "2026-11-27T05:00:00.000Z" }) },
  });
  const result = await mcpCall("get_market_indices", {}, bucket, { now: new Date("2026-11-27T06:00:00.000Z") });
  assert.equal(result.origin, "snapshot");
  assert.equal(result.rows[0].price, 100);
});

test("只有短期快取、受保護快照缺件時仍可服務，來源標 shortterm", async () => {
  const bucket = bucketOf({ shortterm: { [KEY]: shortTermPayload([quoteRow()]) } });
  const result = await mcpCall("get_market_indices", {}, bucket, { now: new Date("2026-11-27T06:00:00.000Z") });
  assert.equal(result.origin, "shortterm");
  assert.equal(result.count, 1);
});

test("指定日期的歷史查詢不列舉短期快取，只走受保護通道", async () => {
  const bucket = bucketOf({
    snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ price: 100 })] } },
    shortterm: { [KEY]: shortTermPayload([quoteRow({ price: 999 })]) },
  });
  const result = await mcpCall("get_market_indices", { from: "2026-11-27", to: "2026-11-27" }, bucket, { now: new Date("2026-11-27T06:00:00.000Z") });
  assert.equal(bucket.calls.some((call) => call.op === "list"), false, "歷史查詢不得列舉短期快取");
  assert.equal(result.origin, "snapshot");
  assert.equal(result.rows[0].price, 100);
});

test("網站最新查詢同樣走短期快取合併路徑", async () => {
  const bucket = bucketOf({
    snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ price: 100 })] } },
    shortterm: { [KEY]: shortTermPayload([quoteRow({ price: 123.5 })]) },
  });
  const overview = await buildMarketOverview(null, bucket, new Date("2026-11-27T06:00:00.000Z"));
  assert.equal(overview.indices.origin, "shortterm+snapshot");
  assert.equal(overview.indices.rows[0].price, 123.5);
});

// ---- 已驗證合成日曆走真實路由 ----

// 空假日表代表「未驗證」而非「全年無休」，因此只列已驗證的市場；其餘市場回 null（unknown）。
const VERIFIED = F.calendarsWithHolidays({ taiwan: ["2026-12-25"], usa: ["2026-11-26"] });

test("calendarsWithHolidays 拒絕半套或無效輸入", () => {
  assert.ok(VERIFIED);
  assert.equal(F.calendarsWithHolidays({ taiwan: [] }), null);
  assert.equal(F.calendarsWithHolidays({ atlantis: ["2026-12-25"] }), null);
  assert.equal(F.calendarsWithHolidays({}), null);
});

test("已驗證合成日曆：網站路由出 stale（非 unknown）", async () => {
  const bucket = bucketOf({ snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ trade_date: "2026-11-27" })] } } });
  const now = new Date("2026-11-30T08:00:00.000Z");
  const plain = await buildMarketOverview("2026-11-27", bucket, now);
  assert.equal(plain.indices.freshness, "unknown", "未授權日曆時維持保守");

  const verified = await buildMarketOverview("2026-11-27", bucket, now, VERIFIED);
  assert.equal(verified.indices.freshness, "stale");
});

test("已驗證合成日曆：MCP 路由出 stale，且與網站同狀態", async () => {
  const bucket = bucketOf({ snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ trade_date: "2026-11-27" })] } } });
  const now = new Date("2026-11-30T08:00:00.000Z");
  const mcp = await mcpCall("get_market_indices", { from: "2026-11-27", to: "2026-11-27" }, bucket, { now, calendars: VERIFIED });
  const site = await buildMarketOverview("2026-11-27", bucket, now, VERIFIED);
  assert.equal(mcp.freshness, "stale");
  assert.equal(site.indices.freshness, "stale");

  const plain = await mcpCall("get_market_indices", { from: "2026-11-27", to: "2026-11-27" }, bucket, { now });
  assert.equal(plain.freshness, "unknown", "未注入日曆時不得宣稱 stale");
});

test("已驗證日曆缺該市場時，該市場回 unknown 而非誤用預設日曆", async () => {
  const onlyUs = F.calendarsWithHolidays({ usa: ["2026-11-26"] });
  const bucket = bucketOf({ snapshots: { "v17/market_quotes.json": { rows: [quoteRow({ trade_date: "2026-11-27" })] } } });
  const overview = await buildMarketOverview("2026-11-27", bucket, new Date("2026-11-30T08:00:00.000Z"), onlyUs);
  assert.equal(overview.indices.freshness, "unknown");
});

test("later listing pages win and invalid cache rows are excluded", async () => {
  const older = KEY.replace("10:00", "09:00");
  const bucket = bucketOf({ shortterm: {
    [older]: shortTermPayload([quoteRow({ price: 90 })]),
    [KEY]: shortTermPayload([quoteRow({ price: -999 }), quoteRow({ price: 110 })]),
  } });
  bucket.list = async ({ cursor }) => cursor
    ? { objects: [{ key: KEY }] }
    : { objects: [{ key: older }], truncated: true, cursor: "next" };
  const result = await S.readShortTermLatest(bucket, "market_quotes", new Date("2026-11-27T12:00:00Z"));
  assert.equal(result.status, "ok");
  assert.deepEqual(result.rows.map(row => row.price), [110]);
});
