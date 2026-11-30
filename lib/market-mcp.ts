// V17 P1：四個唯讀市場工具。只透過 readSnapshot 讀固定鍵，不做任何寫入。
import { isValidIsoDate, readSnapshot, type SnapshotBucket } from "./market-readonly";
import { MARKET_RETENTION_DAYS, assessQuoteFreshness, summarizeFreshness, type CalendarSet, type FreshnessResult, type FreshnessState } from "./market-freshness";
import { readShortTermLatest, type ShortTermScope } from "./market-shortterm";

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const date = { type: "string", format: "date", description: "交易／統計日期 YYYY-MM-DD" };

export const MARKET_INDEX_SYMBOLS = ["TAIEX", "N225", "KOSPI", "SSE", "HSI", "SPX", "IXIC", "DJI"] as const;
type IndexSymbol = (typeof MARKET_INDEX_SYMBOLS)[number];

const INDEX_META: Readonly<Record<IndexSymbol, { market: string; currency: string; timeZone: string }>> = {
  TAIEX: { market: "taiwan", currency: "TWD", timeZone: "Asia/Taipei" },
  N225: { market: "japan", currency: "JPY", timeZone: "Asia/Tokyo" },
  KOSPI: { market: "korea", currency: "KRW", timeZone: "Asia/Seoul" },
  SSE: { market: "china", currency: "CNY", timeZone: "Asia/Shanghai" },
  HSI: { market: "hong_kong", currency: "HKD", timeZone: "Asia/Hong_Kong" },
  SPX: { market: "usa", currency: "USD", timeZone: "America/New_York" },
  IXIC: { market: "usa", currency: "USD", timeZone: "America/New_York" },
  DJI: { market: "usa", currency: "USD", timeZone: "America/New_York" },
};

const VIX_META: Readonly<Record<string, { market: "us" | "taiwan"; timeZone: string }>> = {
  VIX: { market: "us", timeZone: "America/New_York" },
  TAVIX: { market: "taiwan", timeZone: "Asia/Taipei" },
};

const INVESTOR_TYPES = ["foreign", "trust", "dealer", "dealer_self", "dealer_hedge", "total"] as const;

export const MARKET_TOOL_NAMES = [
  "get_market_indices",
  "get_institutional_flows",
  "get_futures_positions",
  "get_vix_indices",
] as const;

export const marketTools = [
  {
    name: "get_market_indices",
    description: "查詢台、日、韓、中、港、美主要指數的已驗證收盤資料；每列附來源、交易日、時區與單位，無資料回 unavailable。",
    inputSchema: {
      type: "object",
      properties: { from: date, to: date, symbol: { type: "string", enum: [...MARKET_INDEX_SYMBOLS] }, session: { type: "string", enum: ["intraday", "close", "night"] } },
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_institutional_flows",
    description: "查詢三大法人現貨買賣超（新台幣元）；保留原始 scope 與投資人類型，不同口徑不合併、不補零。",
    inputSchema: {
      type: "object",
      properties: { from: date, to: date, investor_type: { type: "string", enum: [...INVESTOR_TYPES] }, scope: { type: "string" } },
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_futures_positions",
    description: "查詢外資等投資人台股期貨未平倉（口）；預設外資 TX 全契約月，不混小台或微台，淨額為多減空。",
    inputSchema: {
      type: "object",
      properties: { from: date, to: date, product_code: { type: "string" }, investor_type: { type: "string", enum: [...INVESTOR_TYPES] }, scope: { type: "string" } },
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_vix_indices",
    description: "查詢美、台 VIX 收盤值；兩地來源與時區不同，分列不併算，無資料回 unavailable。",
    inputSchema: {
      type: "object",
      properties: { from: date, to: date, market: { type: "string", enum: ["us", "taiwan"] } },
      additionalProperties: false,
    },
    annotations: readOnly,
  },
];

export type MarketToolOutcome = { ok: true; value: unknown } | { ok: false; error: string };

const MARKET_TOOL_SET: ReadonlySet<string> = new Set(MARKET_TOOL_NAMES);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function dateArg(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isValidIsoDate(value)) throw new Error(`${label} 必須是 YYYY-MM-DD`);
  return value;
}

function textArg(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isText(value)) throw new Error(`${label} 必須是非空字串`);
  return value.trim();
}

function enumArg<T extends string>(value: unknown, label: string, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value as T)) throw new Error(`${label} 僅接受 ${allowed.join("、")}`);
  return value as T;
}

function range(from: string | undefined, to: string | undefined): { from: string | null; to: string | null } {
  if (from && to && from > to) throw new Error("起始日期不可晚於結束日期");
  return { from: from ?? null, to: to ?? null };
}

const inRange = (row: Record<string, unknown>, from?: string, to?: string) => {
  const tradeDate = String(row.trade_date ?? "");
  return (!from || tradeDate >= from) && (!to || tradeDate <= to);
};

const latest = (values: (string | null | undefined)[]): string | null =>
  values.filter((value): value is string => typeof value === "string").sort().at(-1) ?? null;

function unavailable(tool: string, reason: string, filters: Record<string, unknown>, unit: string, timeZone: string) {
  return { status: "unavailable", tool, reason, asOf: null, unit, timeZone, filters, count: 0, skipped: 0, missing: [] as string[], rows: [] as unknown[] };
}

/** 列來源：受保護快照、短期快取，或兩者合併（短期優先，同鍵不重複）。 */
type RowSource = {
  rows: Record<string, unknown>[];
  skipped: number;
  fetchedAt: string | null;
  origin: "snapshot" | "shortterm" | "shortterm+snapshot";
};

/** 同一序列同一交易日的識別鍵；短期快取覆蓋同鍵的受保護列。 */
const seriesKeyOf = (tool: string) => (row: Record<string, unknown>) =>
  tool === "get_market_indices" || tool === "get_vix_indices"
    ? `${String(row.symbol)}|${String(row.trade_date)}|${String(row.session)}`
    : tool === "get_institutional_flows"
      ? `${String(row.investor_type)}|${String(row.scope)}|${String(row.trade_date)}`
      : `${String(row.product_code)}|${String(row.investor_type)}|${String(row.scope)}|${String(row.trade_date)}`;

/**
 * 決定本次查詢的列來源。
 * 只有「最新」查詢（未指定 from/to）才讀短期快取；指定日期一律走受保護歷史通道。
 * 短期快取缺件、逾期或格式不合格時靜默退回受保護快照，並保留其 reason。
 */
async function rowSource(
  tool: string,
  key: string,
  scope: ShortTermScope,
  latestOnly: boolean,
  bucket: SnapshotBucket | undefined,
  now: Date,
): Promise<{ ok: true; source: RowSource } | { ok: false; reason: string }> {
  const shortTerm = latestOnly ? await readShortTermLatest(bucket, scope, now) : null;
  const read = await readSnapshot(bucket, key);
  const shortRows = shortTerm?.status === "ok" ? shortTerm.rows : [];
  if (read.status !== "ok" && shortRows.length === 0) {
    return { ok: false, reason: read.status === "unavailable" ? read.reason : "沒有可用資料" };
  }

  const snapshotRows: Record<string, unknown>[] = read.status === "ok" ? read.rows : [];
  const skipped = read.status === "ok" ? read.skipped : 0;
  const fetchedAt = latest([...snapshotRows, ...shortRows].map((row) => (typeof row.fetched_at === "string" ? row.fetched_at : null)));
  if (shortRows.length === 0) {
    return { ok: true, source: { rows: snapshotRows, skipped, fetchedAt, origin: "snapshot" } };
  }

  const keyOf = seriesKeyOf(tool);
  const merged = new Map<string, Record<string, unknown>>();
  for (const row of snapshotRows) merged.set(keyOf(row), row);
  for (const row of shortRows) merged.set(keyOf(row), row); // 短期快取優先
  return {
    ok: true,
    source: {
      rows: [...merged.values()],
      skipped,
      fetchedAt,
      origin: snapshotRows.length > 0 ? "shortterm+snapshot" : "shortterm",
    },
  };
}

function envelope(tool: string, rows: Record<string, unknown>[], source: RowSource, filters: Record<string, unknown>, unit: string, missing: string[] = []) {
  const asOf = latest(rows.map((row) => String(row.trade_date)));
  return {
    status: missing.length > 0 ? "partial" : "ok",
    tool,
    asOf,
    fetchedAt: source.fetchedAt,
    origin: source.origin,
    unit,
    timeZone: "Asia/Taipei",
    filters,
    count: rows.length,
    skipped: source.skipped,
    missing,
    rows,
  };
}

const byDateDesc = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  String(b.trade_date).localeCompare(String(a.trade_date)) || String(a.symbol ?? a.investor_type ?? "").localeCompare(String(b.symbol ?? b.investor_type ?? ""));

async function marketIndices(args: Record<string, unknown>, bucket: SnapshotBucket | undefined, now: Date) {
  const from = dateArg(args.from, "from");
  const to = dateArg(args.to, "to");
  const filters = { ...range(from, to), symbol: textArg(args.symbol, "symbol") ?? null, session: enumArg(args.session, "session", ["intraday", "close", "night"]) ?? null };
  const symbol = filters.symbol as IndexSymbol | null;
  if (symbol && !MARKET_INDEX_SYMBOLS.includes(symbol)) throw new Error(`symbol 僅接受 ${MARKET_INDEX_SYMBOLS.join("、")}`);

  const source = await rowSource("get_market_indices", "v17/market_quotes.json", "market_quotes", !from && !to, bucket, now);
  if (!source.ok) return unavailable("get_market_indices", source.reason, filters, "index_points", "Asia/Taipei");

  const rows = source.source.rows
    .filter((row) => typeof row.symbol === "string" && Object.hasOwn(INDEX_META, row.symbol) && inRange(row, from, to))
    .filter((row) => !symbol || row.symbol === symbol)
    .filter((row) => !filters.session || row.session === filters.session)
    .map((row) => {
      const meta = INDEX_META[row.symbol as IndexSymbol];
      return {
        symbol: row.symbol,
        market: meta.market,
        trade_date: row.trade_date,
        session: row.session,
        quote_time: (row.quote_time as string | null | undefined) ?? null,
        price: row.price,
        change_pct: (row.change_pct as number | null | undefined) ?? null,
        currency: meta.currency,
        unit: "index_points",
        timeZone: meta.timeZone,
        source: row.source,
        source_url: row.source_url ?? null,
        source_version: row.source_version ?? null,
        fetched_at: row.fetched_at ?? null,
        availability: "available" as const,
      };
    })
    .sort(byDateDesc);

  if (rows.length === 0) return unavailable("get_market_indices", "沒有符合條件的已驗證指數資料", filters, "index_points", "Asia/Taipei");
  const missing = symbol ? [] : MARKET_INDEX_SYMBOLS.filter((code) => !rows.some((row) => row.symbol === code));
  return envelope("get_market_indices", rows, source.source, filters, "index_points", missing);
}

async function institutionalFlows(args: Record<string, unknown>, bucket: SnapshotBucket | undefined, now: Date) {
  const from = dateArg(args.from, "from");
  const to = dateArg(args.to, "to");
  const filters = {
    ...range(from, to),
    investor_type: enumArg(args.investor_type, "investor_type", INVESTOR_TYPES) ?? null,
    scope: textArg(args.scope, "scope") ?? null,
  };

  const source = await rowSource("get_institutional_flows", "v17/institutional_cash_flows.json", "institutional_cash_flows", !from && !to, bucket, now);
  if (!source.ok) return unavailable("get_institutional_flows", source.reason, filters, "TWD", "Asia/Taipei");

  const rows = source.source.rows
    .filter((row) => inRange(row, from, to))
    .filter((row) => !filters.investor_type || row.investor_type === filters.investor_type)
    .filter((row) => !filters.scope || row.scope === filters.scope)
    .map((row) => ({
      trade_date: row.trade_date,
      scope: row.scope,
      investor_type: row.investor_type,
      buy_twd: row.buy_twd,
      sell_twd: row.sell_twd,
      net_twd: row.net_twd,
      unit: "TWD",
      timeZone: "Asia/Taipei",
      source: row.source,
      source_url: row.source_url ?? null,
      source_version: row.source_version ?? null,
      fetched_at: row.fetched_at ?? null,
      availability: "available" as const,
    }))
    .sort(byDateDesc);

  if (rows.length === 0) return unavailable("get_institutional_flows", "沒有符合條件的已驗證法人現貨資料", filters, "TWD", "Asia/Taipei");
  return envelope("get_institutional_flows", rows, source.source, filters, "TWD");
}

async function futuresPositions(args: Record<string, unknown>, bucket: SnapshotBucket | undefined, now: Date) {
  const from = dateArg(args.from, "from");
  const to = dateArg(args.to, "to");
  const product = textArg(args.product_code, "product_code") ?? "TX";
  // 預設只回外資 TX 全契約月；其他合法值須顯式指定，避免混入投信或自營商。
  const investor = enumArg(args.investor_type, "investor_type", INVESTOR_TYPES) ?? "foreign";
  const scope = textArg(args.scope, "scope") ?? "all_contract_months";
  const filters = {
    ...range(from, to),
    product_code: product,
    investor_type: investor,
    scope,
  };

  const source = await rowSource("get_futures_positions", "v17/institutional_futures.json", "institutional_futures", !from && !to, bucket, now);
  if (!source.ok) return unavailable("get_futures_positions", source.reason, filters, "contracts", "Asia/Taipei");

  const rows = source.source.rows
    .filter((row) => row.product_code === product && row.investor_type === investor && row.scope === scope && inRange(row, from, to))
    .map((row) => ({
      trade_date: row.trade_date,
      product_code: row.product_code,
      investor_type: row.investor_type,
      scope: row.scope,
      long_oi: row.long_oi,
      short_oi: row.short_oi,
      net_oi: row.net_oi,
      net_position: (row.net_oi as number) < 0 ? "net_short" : (row.net_oi as number) > 0 ? "net_long" : "flat",
      unit: "contracts",
      timeZone: "Asia/Taipei",
      source: row.source,
      source_url: row.source_url ?? null,
      source_version: row.source_version ?? null,
      fetched_at: row.fetched_at ?? null,
      availability: "available" as const,
    }))
    .sort(byDateDesc);

  if (rows.length === 0) return unavailable("get_futures_positions", "沒有符合條件的已驗證期貨部位資料", filters, "contracts", "Asia/Taipei");
  return envelope("get_futures_positions", rows, source.source, filters, "contracts");
}

async function vixIndices(args: Record<string, unknown>, bucket: SnapshotBucket | undefined, now: Date) {
  const from = dateArg(args.from, "from");
  const to = dateArg(args.to, "to");
  const filters = { ...range(from, to), market: enumArg(args.market, "market", ["us", "taiwan"]) ?? null };

  const source = await rowSource("get_vix_indices", "v17/market_quotes.json", "market_quotes", !from && !to, bucket, now);
  if (!source.ok) return unavailable("get_vix_indices", source.reason, filters, "index_points", "Asia/Taipei");

  const rows = source.source.rows
    .filter((row) => typeof row.symbol === "string" && Object.hasOwn(VIX_META, row.symbol) && inRange(row, from, to))
    .filter((row) => row.session === "close")
    .filter((row) => !filters.market || VIX_META[row.symbol as string].market === filters.market)
    .map((row) => {
      const meta = VIX_META[row.symbol as string];
      return {
        symbol: row.symbol,
        market: meta.market,
        trade_date: row.trade_date,
        session: row.session,
        quote_time: (row.quote_time as string | null | undefined) ?? null,
        price: row.price,
        change_pct: (row.change_pct as number | null | undefined) ?? null,
        unit: "index_points",
        timeZone: meta.timeZone,
        source: row.source,
        source_url: row.source_url ?? null,
        source_version: row.source_version ?? null,
        fetched_at: row.fetched_at ?? null,
        availability: "available" as const,
      };
    })
    .sort(byDateDesc);

  if (rows.length === 0) return unavailable("get_vix_indices", "沒有符合條件的已驗證 VIX 資料", filters, "index_points", "Asia/Taipei");
  const missing = filters.market ? [] : (["us", "taiwan"] as const).filter((market) => !rows.some((row) => row.market === market));
  return envelope("get_vix_indices", rows, source.source, filters, "index_points", missing);
}

const VIX_MARKET: Readonly<Record<string, string>> = { VIX: "usa", TAVIX: "taiwan" };

export function marketOfQuoteSymbol(symbol: string): string {
  return INDEX_META[symbol as IndexSymbol]?.market ?? VIX_MARKET[symbol] ?? "";
}

/** 每列所屬的來源市場；法人與期貨固定為台股日曆。 */
function marketOfRow(tool: string, row: Record<string, unknown>): string {
  if (tool === "get_market_indices" || tool === "get_vix_indices") return marketOfQuoteSymbol(String(row.symbol));
  return "taiwan";
}

const sessionOfRow = (tool: string, row: Record<string, unknown>): string =>
  tool === "get_market_indices" || tool === "get_vix_indices" ? String(row.session ?? "close") : "close";

/**
 * 依可信行情時間標記時效：超期列直接剔除，不以更舊的歷史值回填。
 * 網站與 MCP 共用此層，因此同一快照必得同一狀態。
 */
function applyFreshness(name: string, value: unknown, now: Date, calendars?: CalendarSet) {
  const envelope = value as Record<string, unknown> & { status?: string; rows?: Record<string, unknown>[] };
  if (envelope.status === "unavailable" || !Array.isArray(envelope.rows)) return envelope;
  if (envelope.rows.length === 0) return { ...envelope, freshness: null, retentionDays: MARKET_RETENTION_DAYS };

  const kept: Record<string, unknown>[] = [];
  const results: FreshnessResult[] = [];
  let expired = 0;
  for (const row of envelope.rows) {
    const market = marketOfRow(name, row);
    // 未注入日曆時沿用全域註冊表；注入但缺該市場時傳 null，判定回 unknown（保守）。
    const calendar = calendars === undefined ? undefined : calendars[market] ?? null;
    const result = assessQuoteFreshness({
      market,
      session: sessionOfRow(name, row),
      tradeDate: typeof row.trade_date === "string" ? row.trade_date : null,
      quoteTime: typeof row.quote_time === "string" ? row.quote_time : null,
      now,
      calendar,
    });
    if (result.state === "expired") {
      expired += 1;
      continue;
    }
    kept.push(row);
    results.push(result);
  }

  if (kept.length === 0) {
    return {
      ...envelope,
      status: "unavailable",
      reason: `行情已超過 ${MARKET_RETENTION_DAYS} 天保留期，不以較舊資料回填最新`,
      rows: [],
      count: 0,
      missing: [],
      expiredRows: expired,
      freshness: "expired" as FreshnessState,
      retentionDays: MARKET_RETENTION_DAYS,
    };
  }

  const freshness = summarizeFreshness(results);
  return {
    ...envelope,
    status: expired > 0 && envelope.status === "ok" ? "partial" : envelope.status,
    rows: kept,
    count: kept.length,
    expiredRows: expired,
    freshness,
    retentionDays: MARKET_RETENTION_DAYS,
    freshnessReasons: [...new Set(results.map((item) => item.reason).filter((reason): reason is string => typeof reason === "string"))],
  };
}

/** 非市場工具回 null，讓 site-mcp 續走原本的持倉查詢。 */
export async function callMarketTool(
  name: string,
  args: Record<string, unknown>,
  bucket?: SnapshotBucket,
  options: { now?: Date; calendars?: CalendarSet } = {},
): Promise<MarketToolOutcome | null> {
  if (!MARKET_TOOL_SET.has(name)) return null;
  try {
    const now = options.now ?? new Date();
    if (name === "get_market_indices") return { ok: true, value: applyFreshness(name, await marketIndices(args, bucket, now), now, options.calendars) };
    if (name === "get_institutional_flows") return { ok: true, value: applyFreshness(name, await institutionalFlows(args, bucket, now), now, options.calendars) };
    if (name === "get_futures_positions") return { ok: true, value: applyFreshness(name, await futuresPositions(args, bucket, now), now, options.calendars) };
    return { ok: true, value: applyFreshness(name, await vixIndices(args, bucket, now), now, options.calendars) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "查詢失敗" };
  }
}
