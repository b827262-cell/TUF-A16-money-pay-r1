// V23 RC：季度獲利唯讀端點。只經 readSnapshot 讀固定鍵 v23/quarterly_earnings.json，不做任何寫入、不連外部服務。
import { env } from "cloudflare:workers";
import { isValidIsoDate, readSnapshot, type SnapshotBucket, type SnapshotRow } from "@/lib/market-readonly";

const NO_STORE = { "Cache-Control": "no-store" };
const ALLOWED_PARAMS = new Set(["symbol", "as_of"]);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** 觀測限制：寫進每個回應，讓呼叫端知道本資料的邊界，而非假設它無所不包。 */
const LIMITS = {
  cutoffPolicy: "filing_date 晚於 as_of 的申報一律不可見",
  singleQuarterOnly: true,
  currencyPolicy: "幣別逐列聲明，不轉換、不跨幣合併或加總",
  missingPolicy: "缺淨利或稀釋 EPS 的列在快照層即拒收，不猜補",
  amendmentPolicy: "同季多申報版本全列（依申報日新到舊），不自行挑選或覆寫",
} as const;

const unavailable = (symbol: string, asOf: string | null, reason: string) => ({
  status: "unavailable" as const,
  dataset: "quarterly_earnings",
  symbol,
  asOf,
  reason,
  currencies: [] as string[],
  count: 0,
  skipped: 0,
  limits: LIMITS,
  rows: [] as Record<string, unknown>[],
});

/** 精確標的＋截止日查詢。symbol 必填且精確符合；as_of 為申報日截止線。 */
export async function queryQuarterlyEarnings(args: { symbol: string; asOf: string | null }, bucket?: SnapshotBucket) {
  const { symbol, asOf } = args;
  const read = await readSnapshot(bucket, "v23/quarterly_earnings.json");
  if (read.status !== "ok") return unavailable(symbol, asOf, read.reason);

  const rows = read.rows
    .filter((row) => row.symbol === symbol)
    .filter((row) => asOf === null || String(row.filing_date) <= asOf)
    .map(toEarningsRow)
    .sort(
      (a, b) =>
        String(b.period_end).localeCompare(String(a.period_end)) ||
        (b.fiscal_quarter as number) - (a.fiscal_quarter as number) ||
        String(b.filing_date).localeCompare(String(a.filing_date)),
    );

  if (rows.length === 0) {
    return unavailable(symbol, asOf, "沒有此標的在截止日前已申報的已驗證單季獲利；可能尚未申報、被截止日濾除或未入快照");
  }
  const currencies = [...new Set(rows.map((row) => row.currency as string))].sort();
  return {
    status: "ok" as const,
    dataset: "quarterly_earnings",
    symbol,
    asOf,
    currencies,
    count: rows.length,
    skipped: read.skipped,
    limits: LIMITS,
    rows,
  };
}

/** 欄位即快照所載：不推導、不換算、不補值。 */
function toEarningsRow(row: SnapshotRow) {
  return {
    symbol: row.symbol,
    fiscal_year: row.fiscal_year,
    fiscal_quarter: row.fiscal_quarter,
    period_kind: row.period_kind,
    period_start: row.period_start,
    period_end: row.period_end,
    filing_date: row.filing_date,
    net_income: row.net_income,
    diluted_eps: row.diluted_eps,
    currency: row.currency,
    unit: "reporting_currency",
    source: row.source,
    source_url: row.source_url ?? null,
    source_version: row.source_version ?? null,
    fetched_at: row.fetched_at ?? null,
    availability: "available" as const,
  };
}

/** 只接受 symbol 與 as_of；未知、重複或無效參數一律 400。 */
export function parseEarningsQuery(url: string): { ok: true; symbol: string; asOf: string | null } | { ok: false; error: string } {
  const params = new URL(url).searchParams;
  for (const key of params.keys()) {
    if (!ALLOWED_PARAMS.has(key)) return { ok: false, error: `不支援的參數：${key}` };
  }
  const symbols = params.getAll("symbol");
  if (symbols.length > 1) return { ok: false, error: "symbol 不可重複" };
  if (symbols.length === 0 || !isText(symbols[0])) return { ok: false, error: "symbol 為必填的精確標的代碼" };
  const symbol = symbols[0].trim();
  const asOfList = params.getAll("as_of");
  if (asOfList.length > 1) return { ok: false, error: "as_of 不可重複" };
  if (asOfList.length === 0) return { ok: true, symbol, asOf: null };
  const asOf = asOfList[0];
  if (!isValidIsoDate(asOf)) return { ok: false, error: "as_of 必須是 YYYY-MM-DD" };
  return { ok: true, symbol, asOf };
}

const respond = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

export async function handleMarketEarnings(request: Request, bucket?: SnapshotBucket): Promise<Response> {
  const query = parseEarningsQuery(request.url);
  if (!query.ok) return respond({ error: query.error }, 400);
  try {
    return respond(await queryQuarterlyEarnings({ symbol: query.symbol, asOf: query.asOf }, bucket));
  } catch (error) {
    return respond({ error: error instanceof Error ? error.message : "季度獲利讀取失敗" }, 500);
  }
}

export async function GET(request: Request) {
  return handleMarketEarnings(request, env.BUCKET);
}
