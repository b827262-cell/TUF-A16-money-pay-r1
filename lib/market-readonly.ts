// V17 P1：市場快照唯讀層。只讀固定白名單鍵，只接受已驗證觀測；缺件一律 unavailable，不零補、不混源。
export const SNAPSHOT_KEYS = [
  "v17/market_quotes.json",
  "v17/institutional_cash_flows.json",
  "v17/institutional_futures.json",
  "v17/etf_constituents.json",
  "v17/macro_observations.json",
  "v23/quarterly_earnings.json",
] as const;

export type SnapshotKey = (typeof SNAPSHOT_KEYS)[number];

export type SnapshotDataset =
  | "market_quotes"
  | "institutional_cash_flows"
  | "institutional_futures"
  | "etf_constituents"
  | "macro_observations"
  | "quarterly_earnings";

const DATASET_BY_KEY: Readonly<Record<SnapshotKey, SnapshotDataset>> = {
  "v17/market_quotes.json": "market_quotes",
  "v17/institutional_cash_flows.json": "institutional_cash_flows",
  "v17/institutional_futures.json": "institutional_futures",
  "v17/etf_constituents.json": "etf_constituents",
  "v17/macro_observations.json": "macro_observations",
  "v23/quarterly_earnings.json": "quarterly_earnings",
};

/** 只暴露 R2 的唯讀方法；worker 傳入的視圖沒有寫入能力。 */
export type SnapshotBucket = {
  list?(options: { prefix: string; cursor?: string; limit?: number }): Promise<{ objects?: { key?: string }[]; truncated?: boolean; cursor?: string }>;
  get(key: string): Promise<{ text(): Promise<string> } | null> };

export type SnapshotRow = {
  dataset: SnapshotDataset;
  trade_date: string;
  source: string;
  source_url: string | null;
  source_version: string | null;
  fetched_at: string | null;
  verification_status: "verified";
  [field: string]: unknown;
};

export type SnapshotRead =
  | { status: "ok"; key: SnapshotKey; dataset: SnapshotDataset; rows: SnapshotRow[]; skipped: number }
  | { status: "unavailable"; key: string; reason: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SESSIONS: ReadonlySet<string> = new Set(["intraday", "close", "night"]);
/** ISO 4217 三字碼（大小寫視同契約：只收大寫）。 */
const CURRENCY_CODE = /^[A-Z]{3}$/;

/** 單季日曆跨度檢查：80–100 日涵蓋各種 4-4-5／13 週曆，排除半年（~182）與全年（~365）。 */
export function quarterSpanDays(periodStart: string, periodEnd: string): number | null {
  if (!isValidIsoDate(periodStart) || !isValidIsoDate(periodEnd) || periodStart >= periodEnd) return null;
  const days = (Date.parse(`${periodEnd}T00:00:00Z`) - Date.parse(`${periodStart}T00:00:00Z`)) / 86_400_000;
  return days >= 80 && days <= 100 ? days : null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isCount = (value: unknown): value is number => isNumber(value) && Number.isInteger(value) && value >= 0;
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** 日期需存在於日曆，避免 2026-02-30 這類看似合格的字串。 */
export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function hasCommonFields(dataset: SnapshotDataset, row: Record<string, unknown>): boolean {
  return (
    row.dataset === dataset &&
    isValidIsoDate(row.trade_date) &&
    isText(row.source) &&
    row.verification_status === "verified" &&
    (row.source_url === undefined || row.source_url === null || isText(row.source_url)) &&
    (row.source_version === undefined || row.source_version === null || isText(row.source_version)) &&
    (row.fetched_at === undefined || row.fetched_at === null || isText(row.fetched_at))
  );
}

export function isValidRow(dataset: SnapshotDataset, raw: unknown): raw is SnapshotRow {
  if (!isObject(raw) || !hasCommonFields(dataset, raw)) return false;
  if (dataset === "market_quotes") {
    return (
      isText(raw.symbol) &&
      typeof raw.session === "string" &&
      SESSIONS.has(raw.session) &&
      isNumber(raw.price) &&
      raw.price >= 0 &&
      (raw.change_pct === null || isNumber(raw.change_pct)) &&
      (raw.quote_time === undefined || raw.quote_time === null || isText(raw.quote_time))
    );
  }
  if (dataset === "institutional_cash_flows") {
    return (
      isText(raw.investor_type) &&
      isText(raw.scope) &&
      isNumber(raw.buy_twd) &&
      isNumber(raw.sell_twd) &&
      isNumber(raw.net_twd) &&
      Math.abs(raw.net_twd - (raw.buy_twd - raw.sell_twd)) < 1e-6
    );
  }
  if (dataset === "institutional_futures") {
    return (
      isText(raw.product_code) &&
      isText(raw.investor_type) &&
      isText(raw.scope) &&
      isCount(raw.long_oi) &&
      isCount(raw.short_oi) &&
      isNumber(raw.net_oi) &&
      raw.net_oi === raw.long_oi - raw.short_oi
    );
  }
  if (dataset === "quarterly_earnings") {
    // V23：單季獲利。只收 period_kind="quarter" 的單季區間；全年／YTD 累計拒收。
    // 淨利與稀釋 EPS 缺任一即整列拒收（不猜缺值）；幣別逐列聲明，不轉換、不合併。
    return (
      isText(raw.symbol) &&
      isCount(raw.fiscal_year) &&
      raw.fiscal_year >= 1900 &&
      isCount(raw.fiscal_quarter) &&
      raw.fiscal_quarter >= 1 &&
      raw.fiscal_quarter <= 4 &&
      raw.period_kind === "quarter" &&
      isValidIsoDate(raw.period_start) &&
      isValidIsoDate(raw.period_end) &&
      isValidIsoDate(raw.filing_date) &&
      raw.period_start < raw.period_end &&
      raw.filing_date >= raw.period_end &&
      quarterSpanDays(String(raw.period_start), String(raw.period_end)) !== null &&
      raw.trade_date === raw.period_end &&
      isNumber(raw.net_income) &&
      isNumber(raw.diluted_eps) &&
      isText(raw.currency) &&
      CURRENCY_CODE.test(raw.currency)
    );
  }
  // ETF 與總經的欄位由對應分析工具依各資料契約驗證。
  return true;
}

/** 讀取單一固定鍵；鍵不在白名單時不觸碰 bucket。 */
export async function readSnapshot(bucket: SnapshotBucket | undefined, key: string): Promise<SnapshotRead> {
  // 只認自有鍵：避免 constructor／toString 這類原型名稱被當成白名單。
  const dataset = Object.hasOwn(DATASET_BY_KEY, key) ? DATASET_BY_KEY[key as SnapshotKey] : undefined;
  if (!dataset) return { status: "unavailable", key, reason: "不允許的快照鍵；僅接受固定白名單" };
  if (!bucket) return { status: "unavailable", key, reason: "未設定唯讀快照來源" };

  let object: { text(): Promise<string> } | null;
  try {
    object = await bucket.get(key);
  } catch {
    return { status: "unavailable", key, reason: "讀取快照失敗" };
  }
  if (!object) return { status: "unavailable", key, reason: "快照不存在" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(await object.text());
  } catch {
    return { status: "unavailable", key, reason: "快照不是合法 JSON" };
  }
  if (!isObject(parsed) || !Array.isArray(parsed.rows)) {
    return { status: "unavailable", key, reason: "快照缺少 rows 陣列" };
  }

  const rows: SnapshotRow[] = [];
  let skipped = 0;
  for (const raw of parsed.rows) {
    if (isValidRow(dataset, raw)) rows.push(raw);
    else skipped += 1;
  }
  if (rows.length === 0) {
    return { status: "unavailable", key, reason: skipped > 0 ? "快照沒有合格的已驗證觀測" : "快照沒有觀測資料" };
  }
  return { status: "ok", key: key as SnapshotKey, dataset, rows, skipped };
}
