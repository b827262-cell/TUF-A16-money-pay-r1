// V18：/api/market/overview 契約測試。全部使用合成 R2，不連網路、不碰 DB。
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

const { GET, handleMarketOverview } = await vite.ssrLoadModule("/app/api/market/overview/route.ts");

const base = {
  source: "SYNTH",
  source_url: "https://example.invalid/src",
  source_version: "synth-v1",
  fetched_at: "2026-11-27T09:00:00.000+00:00",
  verification_status: "verified",
};

const quote = (over = {}) => ({ ...base, dataset: "market_quotes", session: "close", price: 100, change_pct: 0.5, quote_time: null, ...over });
const flow = (over = {}) => ({ ...base, dataset: "institutional_cash_flows", investor_type: "foreign", scope: "synth_spot", buy_twd: 1000, sell_twd: 400, net_twd: 600, ...over });
const future = (over = {}) => ({
  ...base,
  dataset: "institutional_futures",
  product_code: "TX",
  investor_type: "foreign",
  scope: "all_contract_months",
  long_oi: 1000,
  short_oi: 5000,
  net_oi: -4000,
  ...over,
});

const SYMBOLS = ["TAIEX", "N225", "KOSPI", "SSE", "HSI", "SPX", "IXIC", "DJI"];

const fullQuotes = [
  ...SYMBOLS.map((symbol) => quote({ symbol, trade_date: "2026-11-27", price: 100, change_pct: 0.5 })),
  quote({ symbol: "TAIEX", trade_date: "2026-11-26", price: 90, change_pct: -1 }),
  // 盤中列較新，但指數只取收盤，不得取代 2026-11-27 的 close。
  quote({ symbol: "TAIEX", trade_date: "2026-11-28", session: "intraday", price: 999, change_pct: 9 }),
  quote({ symbol: "VIX", trade_date: "2026-11-27", price: 20.5, change_pct: 2.5 }),
  quote({ symbol: "VIX", trade_date: "2026-11-27", session: "intraday", price: 21.25, change_pct: 3.75 }),
  quote({ symbol: "TAVIX", trade_date: "2026-11-27", price: 25.75, change_pct: -1.5 }),
  quote({ symbol: "N225", trade_date: "2026-11-27", source: "", price: 1 }),
];

const files = {
  "v17/market_quotes.json": { rows: fullQuotes },
  "v17/institutional_cash_flows.json": {
    rows: [
      flow({ trade_date: "2026-11-27", net_twd: 600 }),
      flow({ trade_date: "2026-11-26", buy_twd: 10, sell_twd: 5, net_twd: 5 }),
      flow({ trade_date: "2026-11-27", investor_type: "trust", buy_twd: 300, sell_twd: 500, net_twd: -200 }),
      flow({ trade_date: "2026-11-27", scope: "synth_other_scope", buy_twd: 700, sell_twd: 100, net_twd: 600 }),
      flow({ trade_date: "2026-11-27", investor_type: "total", buy_twd: 2000, sell_twd: 900, net_twd: 1100 }),
    ],
  },
  "v17/institutional_futures.json": {
    rows: [
      future({ trade_date: "2026-11-27", net_oi: -4000 }),
      future({ trade_date: "2026-11-26", long_oi: 900, short_oi: 1000, net_oi: -100 }),
      future({ trade_date: "2026-11-27", product_code: "MX", long_oi: 10, short_oi: 30, net_oi: -20 }),
      future({ trade_date: "2026-11-27", investor_type: "trust", long_oi: 200, short_oi: 100, net_oi: 100 }),
    ],
  },
};

const bucketOf = (contents = files) => ({
  get: async (key) => {
    const body = contents[key];
    if (!body) return null;
    return { text: async () => JSON.stringify(body) };
  },
});

const request = (query = "") => new Request(`http://localhost/api/market/overview${query}`);
const read = async (response) => ({ response, body: await response.json() });

test("空快照：仍回 200，四組各自 unavailable 並保留 reason", async () => {
  const { response, body } = await read(await handleMarketOverview(request(), bucketOf({})));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(body).sort(), ["date", "futures", "indices", "institutional", "vix"]);
  assert.equal(body.date, null);
  for (const key of ["indices", "institutional", "futures", "vix"]) {
    assert.equal(body[key].status, "unavailable", key);
    assert.deepEqual(body[key].rows, [], key);
    assert.equal(typeof body[key].reason, "string", key);
    assert.ok(body[key].reason.length > 0, key);
  }
  assert.equal(body.indices.unit, "index_points");
  assert.equal(body.institutional.unit, "TWD");
  assert.equal(body.futures.unit, "contracts");
});

test("無 date：每個序列取最新一筆，指數只取收盤，跨交易日可並存", async () => {
  const { response, body } = await read(await handleMarketOverview(request(), bucketOf()));
  assert.equal(response.status, 200);
  assert.equal(body.date, null);
  assert.equal(body.indices.status, "ok");
  assert.deepEqual(body.indices.missing, []);
  assert.equal(body.indices.rows.length, 8);
  const taiex = body.indices.rows.filter((row) => row.symbol === "TAIEX");
  assert.equal(taiex.length, 1);
  assert.equal(taiex[0].trade_date, "2026-11-27");
  assert.equal(taiex[0].price, 100);
  assert.ok(body.indices.rows.every((row) => row.trade_date === "2026-11-27"));
  assert.ok(body.indices.rows.every((row) => !("session" in row) && !("fetched_at" in row)));
  assert.equal(body.indices.asOf, "2026-11-27");
});

test("無 date：法人每個 investor_type／scope 各留一筆，不合成總計", async () => {
  const { body } = await read(await handleMarketOverview(request(), bucketOf()));
  assert.equal(body.institutional.status, "ok");
  assert.equal(body.institutional.rows.length, 4);
  const keys = body.institutional.rows.map((row) => `${row.investor_type}|${row.scope}`).sort();
  assert.deepEqual(keys, ["foreign|synth_other_scope", "foreign|synth_spot", "total|synth_spot", "trust|synth_spot"]);
  const foreign = body.institutional.rows.find((row) => row.investor_type === "foreign" && row.scope === "synth_spot");
  assert.equal(foreign.trade_date, "2026-11-27");
  assert.equal(foreign.net_twd, 600);
  assert.equal(foreign.buy_twd - foreign.sell_twd, foreign.net_twd);
  assert.ok(body.institutional.rows.every((row) => !("unit" in row) && !("timeZone" in row)));
});

test("無 date：期貨預設只回 TX／foreign／全契約月，不混小台", async () => {
  const { body } = await read(await handleMarketOverview(request(), bucketOf()));
  assert.equal(body.futures.status, "ok");
  assert.equal(body.futures.rows.length, 1);
  assert.equal(body.futures.rows[0].product_code, "TX");
  assert.equal(body.futures.rows[0].investor_type, "foreign");
  assert.equal(body.futures.rows[0].scope, "all_contract_months");
  assert.equal(body.futures.rows[0].trade_date, "2026-11-27");
  assert.equal(body.futures.rows[0].net_oi, -4000);
  assert.equal(body.futures.unit, "contracts");
});

test("VIX 只取收盤且與指數分開，兩地各自一列", async () => {
  const { body } = await read(await handleMarketOverview(request(), bucketOf()));
  assert.equal(body.vix.status, "ok");
  assert.deepEqual(body.vix.rows.map((row) => row.symbol).sort(), ["TAVIX", "VIX"]);
  assert.equal(body.vix.rows.find((row) => row.symbol === "VIX").price, 20.5);
  assert.equal(body.vix.rows.find((row) => row.symbol === "TAVIX").price, 25.75);
  assert.ok(!body.indices.rows.some((row) => row.symbol === "VIX"));
  assert.ok(!body.vix.rows.some((row) => row.symbol === "TAIEX"));
});

test("date=2026-11-26：只回該交易日，其他日期不得混入", async () => {
  const { response, body } = await read(await handleMarketOverview(request("?date=2026-11-26"), bucketOf()));
  assert.equal(response.status, 200);
  assert.equal(body.date, "2026-11-26");
  assert.deepEqual(body.indices.rows.map((row) => row.symbol), ["TAIEX"]);
  assert.equal(body.indices.rows[0].price, 90);
  assert.equal(body.indices.status, "partial");
  assert.ok(body.indices.missing.includes("N225"));
  assert.equal(body.institutional.rows.length, 1);
  assert.equal(body.institutional.rows[0].trade_date, "2026-11-26");
  assert.equal(body.institutional.rows[0].net_twd, 5);
  assert.equal(body.futures.rows.length, 1);
  assert.equal(body.futures.rows[0].trade_date, "2026-11-26");
  assert.equal(body.futures.rows[0].net_oi, -100);
  assert.equal(body.vix.status, "unavailable");
  assert.deepEqual(body.vix.rows, []);
});

test("部分來源缺件：該組 partial 並列出 missing，其餘照常", async () => {
  const partial = {
    ...files,
    "v17/market_quotes.json": { rows: [quote({ symbol: "TAIEX", trade_date: "2026-11-27" })] },
  };
  const { response, body } = await read(await handleMarketOverview(request(), bucketOf(partial)));
  assert.equal(response.status, 200);
  assert.equal(body.indices.status, "partial");
  assert.deepEqual(body.indices.missing.sort(), ["DJI", "HSI", "IXIC", "KOSPI", "N225", "SPX", "SSE"]);
  assert.equal(body.indices.rows.length, 1);
  assert.equal(body.institutional.status, "ok");
  assert.equal(body.futures.status, "ok");
  assert.equal(body.vix.status, "unavailable");
});

test("參數錯誤一律 400 且附 no-store", async () => {
  const cases = [
    ["?symbol=TAIEX", /不支援的參數/],
    ["?date=2026-11-27&date=2026-11-26", /不可重複/],
    ["?date=2026-02-30", /YYYY-MM-DD/],
    ["?date=20261127", /YYYY-MM-DD/],
    ["?date=", /YYYY-MM-DD/],
    ["?date=2026-11-27&extra=1", /不支援的參數/],
  ];
  for (const [query, pattern] of cases) {
    const { response, body } = await read(await handleMarketOverview(request(query), bucketOf()));
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("cache-control"), "no-store", query);
    assert.equal(typeof body.error, "string", query);
    assert.match(body.error, pattern, query);
    assert.deepEqual(Object.keys(body), ["error"], query);
  }
});

test("讀取失敗不外洩例外：回 200 並在該組標 unavailable", async () => {
  const broken = { get: async () => { throw new Error("r2 down"); } };
  const { response, body } = await read(await handleMarketOverview(request(), broken));
  assert.equal(response.status, 200);
  for (const key of ["indices", "institutional", "futures", "vix"]) {
    assert.equal(body[key].status, "unavailable", key);
    assert.deepEqual(body[key].rows, [], key);
    assert.equal(body[key].reason, "讀取快照失敗", key);
  }
});

test("GET 未綁 BUCKET 時走同一路徑，四組 unavailable 且 no-store", async () => {
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assert.equal(body.date, null);
  for (const key of ["indices", "institutional", "futures", "vix"]) {
    assert.equal(body[key].status, "unavailable", key);
    assert.equal(body[key].reason, "未設定唯讀快照來源", key);
  }
});

test("回應不得出現 portfolio 或快照寫入相關欄位", async () => {
  const { body } = await read(await handleMarketOverview(request(), bucketOf()));
  const text = JSON.stringify(body);
  assert.ok(!/portfolio|holdings|snapshotId|importId/i.test(text));
});
