import { env } from "cloudflare:workers";
import { MARKET_INDEX_SYMBOLS, marketOfQuoteSymbol } from "@/lib/market-mcp";
import { assessQuoteFreshness } from "@/lib/market-freshness";
import { isValidIsoDate, readSnapshot, type SnapshotBucket, type SnapshotRow } from "@/lib/market-readonly";
import { closeTechnicals, institutionalFiveDay, matchedTaiwanBasis } from "@/lib/market-technicals";

const symbols = new Set<string>([...MARKET_INDEX_SYMBOLS, "VIX", "TAVIX"]);
const noStore = { "Cache-Control": "no-store" };

function quoteInstant(value: unknown) {
  return typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
}

function delivery(row: SnapshotRow, cutoff: string | null, now: number) {
  const freshness = cutoff ? null : assessQuoteFreshness({
    market: marketOfQuoteSymbol(String(row.symbol)),
    session: String(row.session),
    tradeDate: row.trade_date,
    quoteTime: typeof row.quote_time === "string" ? row.quote_time : null,
    now: new Date(now),
  });
  if (freshness?.state === "expired") return null;
  const instant = quoteInstant(row.quote_time);
  const quoteTime = Number.isFinite(instant) ? new Date(instant).toISOString() : null;
  const age = now - instant;
  const delayMinutes = typeof row.delay_minutes === "number" && Number.isFinite(row.delay_minutes) && row.delay_minutes > 0 ? row.delay_minutes : null;
  const mode = cutoff ? "historical" : row.session === "close" ? "close"
    : row.quote_delivery === "delayed" && delayMinutes !== null && age >= 0 && age <= (delayMinutes + 5) * 60_000 ? "delayed"
    : row.quote_delivery === "real_time" && age >= 0 && age <= 60_000 ? "real_time" : "snapshot";
  return { mode, freshness: freshness?.state ?? null, session: row.session, delayMinutes: mode === "delayed" ? delayMinutes : null, tradeDate: row.trade_date, quoteTime, fetchedAt: row.fetched_at ?? null, source: row.source, sourceUrl: row.source_url ?? null, price: row.price };
}

export async function handleMarketAnalysis(request: Request, bucket?: SnapshotBucket, now = Date.now()): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const symbol = params.get("symbol") ?? "TAIEX";
  const date = params.get("date");
  if ([...params.keys()].some((key) => key !== "symbol" && key !== "date") || params.getAll("symbol").length > 1 || params.getAll("date").length > 1 || !symbols.has(symbol) || date !== null && !isValidIsoDate(date)) {
    return Response.json({ error: "查詢代碼或日期無效" }, { status: 400, headers: noStore });
  }
  const [quotes, cash] = await Promise.all([readSnapshot(bucket, "v17/market_quotes.json"), readSnapshot(bucket, "v17/institutional_cash_flows.json")]);
  const quoteRows = quotes.status === "ok" ? quotes.rows : [];
  const ordered = quoteRows.filter((row) => row.symbol === symbol && (!date || row.trade_date <= date))
    .sort((a, b) => b.trade_date.localeCompare(a.trade_date));
  const close = ordered.find((row) => row.session === "close");
  const trade = ordered.filter((row) => row.session === "intraday" && (!date || row.trade_date === date))
    .sort((a, b) => b.trade_date.localeCompare(a.trade_date) || (quoteInstant(b.quote_time) || 0) - (quoteInstant(a.quote_time) || 0))[0];
  const cashRows = cash.status === "ok" ? cash.rows : [];
  const selectedCash = new Map<string, SnapshotRow>();
  for (const row of cashRows.filter((item) => !date || item.trade_date <= date).sort((a, b) => b.trade_date.localeCompare(a.trade_date))) {
    const key = JSON.stringify([row.source, row.scope, row.investor_type]);
    if (!selectedCash.has(key)) selectedCash.set(key, row);
  }
  const institutional = [...selectedCash.values()].map((row) => ({ source: row.source, investorType: row.investor_type, scope: row.scope, ...institutionalFiveDay(cashRows, row, date) }));
  const closeDelivery = close && (!date || close.trade_date === date) ? delivery(close, date, now) : null;
  const tradeDelivery = trade ? delivery(trade, date, now) : null;
  return Response.json({
    symbol, date,
    quoteStatus: closeDelivery || tradeDelivery ? "available" : "unavailable",
    close: closeDelivery,
    intraday: tradeDelivery,
    technicals: close ? closeTechnicals(quoteRows, symbol, close.source, close.scope, date ?? close.trade_date) : null,
    institutional,
    basis: matchedTaiwanBasis(quoteRows, date),
  }, { headers: noStore });
}

export async function GET(request: Request) {
  return handleMarketAnalysis(request, env.BUCKET);
}
