// V18：網站唯讀行情端點。只經 market-mcp 讀固定白名單快照，不碰 portfolio、DB 或寫入。
import { env } from "cloudflare:workers";
import { callMarketTool } from "@/lib/market-mcp";
import type { SnapshotBucket } from "@/lib/market-readonly";
import type { CalendarSet } from "@/lib/market-freshness";

type Status = "ok" | "partial" | "unavailable";

type Block = {
  status: Status;
  asOf: string | null;
  unit: string;
  missing: string[];
  rows: Record<string, unknown>[];
  reason?: string;
  freshness?: string | null;
  retentionDays?: number | null;
  expiredRows?: number;
  origin?: string;
};

type ToolEnvelope = {
  status: Status;
  asOf: string | null;
  unit: string;
  missing?: string[];
  reason?: string;
  rows: Record<string, unknown>[];
  freshness?: string | null;
  retentionDays?: number;
  expiredRows?: number;
  origin?: string;
};

type Overview = {
  date: string | null;
  indices: Block;
  institutional: Block;
  futures: Block;
  vix: Block;
};

const NO_STORE = { "Cache-Control": "no-store" };
const ALLOWED_PARAMS = new Set(["date"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const isRealDate = (value: string): boolean => {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
};

/** 每組只留最新一筆；同交易日重複列取排序後第一筆，不跨口徑相加。 */
function latestPerSeries(rows: Record<string, unknown>[], keyOf: (row: Record<string, unknown>) => string) {
  const seen = new Set<string>();
  const picked: Record<string, unknown>[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(row);
  }
  return picked;
}

const pickIndex = (row: Record<string, unknown>) => ({
  symbol: row.symbol,
  price: row.price,
  change_pct: row.change_pct,
  trade_date: row.trade_date,
  source: row.source,
  source_url: row.source_url ?? null,
  timeZone: row.timeZone,
});

const pickFlow = (row: Record<string, unknown>) => ({
  investor_type: row.investor_type,
  scope: row.scope,
  buy_twd: row.buy_twd,
  sell_twd: row.sell_twd,
  net_twd: row.net_twd,
  trade_date: row.trade_date,
  source: row.source,
  source_url: row.source_url ?? null,
});

const pickFuture = (row: Record<string, unknown>) => ({
  product_code: row.product_code,
  investor_type: row.investor_type,
  scope: row.scope,
  long_oi: row.long_oi,
  short_oi: row.short_oi,
  net_oi: row.net_oi,
  trade_date: row.trade_date,
  source: row.source,
  source_url: row.source_url ?? null,
});

/** 工具回傳的 envelope 只在此轉為畫面契約形狀；空來源保留欄位與 reason。 */
function toBlock(value: unknown, pick: (row: Record<string, unknown>) => Record<string, unknown>, keyOf: (row: Record<string, unknown>) => string): Block {
  const envelope = value as ToolEnvelope;
  const freshness = envelope.freshness ?? null;
  const retentionDays = envelope.retentionDays ?? null;
  const expiredRows = envelope.expiredRows ?? 0;
  const origin = envelope.origin;
  if (envelope.status === "unavailable") {
    return { status: "unavailable", asOf: null, unit: envelope.unit, missing: [], rows: [], reason: envelope.reason ?? "沒有可用資料", freshness, retentionDays, expiredRows, origin };
  }
  const rows = latestPerSeries(envelope.rows.map(pick), keyOf);
  return {
    status: envelope.status,
    asOf: envelope.asOf,
    unit: envelope.unit,
    missing: envelope.missing ?? [],
    rows,
    freshness,
    retentionDays,
    expiredRows,
    origin,
  };
}

const unavailableBlock = (reason: string, unit: string): Block => ({ status: "unavailable", asOf: null, unit, missing: [], rows: [], reason });

const failed = (value: { ok: false; error: string } | null, unit: string): Block => unavailableBlock(value?.error ?? "查詢失敗", unit);

export async function buildMarketOverview(date: string | null, bucket?: SnapshotBucket, now?: Date, calendars?: CalendarSet): Promise<Overview> {
  const range = date ? { from: date, to: date } : {};
  const options = { ...(now ? { now } : {}), ...(calendars ? { calendars } : {}) };

  const [indices, institutional, futures, vix] = await Promise.all([
    callMarketTool("get_market_indices", { ...range, session: "close" }, bucket, options),
    callMarketTool("get_institutional_flows", { ...range }, bucket, options),
    callMarketTool("get_futures_positions", { ...range }, bucket, options),
    callMarketTool("get_vix_indices", { ...range }, bucket, options),
  ]);

  return {
    date,
    indices: indices?.ok ? toBlock(indices.value, pickIndex, (row) => String(row.symbol)) : failed(indices, "index_points"),
    institutional: institutional?.ok
      ? toBlock(institutional.value, pickFlow, (row) => `${String(row.investor_type)}|${String(row.scope)}`)
      : failed(institutional, "TWD"),
    futures: futures?.ok
      ? toBlock(futures.value, pickFuture, (row) => `${String(row.product_code)}|${String(row.investor_type)}|${String(row.scope)}`)
      : failed(futures, "contracts"),
    vix: vix?.ok ? toBlock(vix.value, pickIndex, (row) => String(row.symbol)) : failed(vix, "index_points"),
  };
}

/** 只接受單一合法 date；未知、重複或無效參數一律 400。 */
export function parseOverviewQuery(url: string): { ok: true; date: string | null } | { ok: false; error: string } {
  const params = new URL(url).searchParams;
  for (const key of params.keys()) {
    if (!ALLOWED_PARAMS.has(key)) return { ok: false, error: `不支援的參數：${key}` };
  }
  const dates = params.getAll("date");
  if (dates.length > 1) return { ok: false, error: "date 不可重複" };
  if (dates.length === 0) return { ok: true, date: null };
  const date = dates[0];
  if (!isRealDate(date)) return { ok: false, error: "date 必須是 YYYY-MM-DD" };
  return { ok: true, date };
}

const respond = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

export async function handleMarketOverview(request: Request, bucket?: SnapshotBucket, now?: Date, calendars?: CalendarSet): Promise<Response> {
  const query = parseOverviewQuery(request.url);
  if (!query.ok) return respond({ error: query.error }, 400);
  try {
    return respond(await buildMarketOverview(query.date, bucket, now, calendars));
  } catch (error) {
    return respond({ error: error instanceof Error ? error.message : "行情讀取失敗" }, 500);
  }
}

export async function GET(request: Request) {
  return handleMarketOverview(request, env.BUCKET);
}
