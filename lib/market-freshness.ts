// RC2：行情時效判定。純函式，只依來源日曆與 UTC 時鐘，不讀 DB／R2、不寫入。
// 保留期以「可信行情時間」計算，不以抓取時間回填；抓取時間僅隨列輸出，不參與判定。

export const MARKET_RETENTION_DAYS = 7;
export const MARKET_RETENTION_MS = MARKET_RETENTION_DAYS * 24 * 60 * 60 * 1000;
/** 時鐘容差：可信時間略早於 now 仍視為同時，略晚超過此值視為未來時間。 */
export const MARKET_CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
/** 收盤後允許的發布延遲。 */
export const MARKET_PUBLISH_GRACE_MS = 2 * 60 * 60 * 1000;
/** 盤中報價超過此值即視為延遲。 */
export const MARKET_REALTIME_WINDOW_MS = 15 * 60 * 1000;

export type QuoteKind = "realtime" | "delayed" | "close" | "historical";
export type FreshnessState = "fresh" | "stale" | "expired" | "unknown";
export type CalendarCoverage = "weekend_and_holidays" | "weekend_only" | "none";

export type MarketCalendar = {
  timeZone: string;
  /** 收盤時刻（當地分鐘，0=00:00）。 */
  closeLocalMinutes: number;
  /** 週末（0=週日）。 */
  weekend: readonly number[];
  /** 國定假日（YYYY-MM-DD）；目前未提供者為空集合，代表只套用週末規則。 */
  holidays: ReadonlySet<string>;
};

const SATURDAY = 6;
const SUNDAY = 0;

export const MARKET_CALENDARS: Readonly<Record<string, MarketCalendar>> = {
  taiwan: { timeZone: "Asia/Taipei", closeLocalMinutes: 13 * 60 + 30, weekend: [SUNDAY, SATURDAY], holidays: new Set<string>() },
  japan: { timeZone: "Asia/Tokyo", closeLocalMinutes: 15 * 60, weekend: [SUNDAY, SATURDAY], holidays: new Set<string>() },
  korea: { timeZone: "Asia/Seoul", closeLocalMinutes: 15 * 60 + 30, weekend: [SUNDAY, SATURDAY], holidays: new Set<string>() },
  china: { timeZone: "Asia/Shanghai", closeLocalMinutes: 15 * 60, weekend: [SUNDAY, SATURDAY], holidays: new Set<string>() },
  hong_kong: { timeZone: "Asia/Hong_Kong", closeLocalMinutes: 16 * 60, weekend: [SUNDAY, SATURDAY], holidays: new Set<string>() },
  usa: { timeZone: "America/New_York", closeLocalMinutes: 16 * 60, weekend: [SUNDAY, SATURDAY], holidays: new Set<string>() },
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HAS_OFFSET = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

export const isIsoDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
};

export const hasExplicitOffset = (value: unknown): boolean => typeof value === "string" && HAS_OFFSET.test(value.trim());

/** 以 Intl 取得某 UTC 時刻在指定時區的位移（毫秒）。 */
function zoneOffsetMs(timeZone: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour") % 24, pick("minute"), pick("second"));
  return asUtc - instant.getTime();
}

/** 當地日期＋當地分鐘 → UTC 時刻（處理日光節約的兩段式換算）。 */
export function zonedToUtc(timeZone: string, date: string, minutesOfDay: number): Date | null {
  if (!isIsoDate(date)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const naive = Date.UTC(year, month - 1, day) + minutesOfDay * 60_000;
  const first = naive - zoneOffsetMs(timeZone, new Date(naive));
  const second = naive - zoneOffsetMs(timeZone, new Date(first));
  return new Date(second);
}

export function marketCloseUtc(market: string, tradeDate: string, calendarOverride?: MarketCalendar | null): Date | null {
  const calendar = calendarOverride === undefined ? MARKET_CALENDARS[market] : calendarOverride;
  if (!calendar) return null;
  return zonedToUtc(calendar.timeZone, tradeDate, calendar.closeLocalMinutes);
}

/**
 * 以已驗證假日表產生新日曆（不改動全域註冊表）。
 * 未提供假日表時，判定不會宣稱「已逾期」，只回 unknown，避免假日被誤判為交易日。
 */
export function calendarWithHolidays(market: string, dates: readonly string[]): MarketCalendar | null {
  const base = MARKET_CALENDARS[market];
  if (!base || dates.length === 0 || !dates.every(isIsoDate)) return null;
  return { ...base, holidays: new Set(dates) };
}

/** 一組已驗證日曆；未列出的市場視為「無日曆」，判定回 unknown（保守）。 */
export type CalendarSet = Readonly<Record<string, MarketCalendar>>;

/**
 * 由已驗證假日表建立整組日曆。任一市場未知、日期不合法或表為空即回 null：
 * 寧可不用，也不接受半套日曆（避免部分市場被誤標 stale）。
 */
export function calendarsWithHolidays(entries: Readonly<Record<string, readonly string[]>>): CalendarSet | null {
  const built: Record<string, MarketCalendar> = {};
  const markets = Object.keys(entries);
  if (markets.length === 0) return null;
  for (const market of markets) {
    const calendar = calendarWithHolidays(market, entries[market]);
    if (!calendar) return null;
    built[market] = calendar;
  }
  return built;
}

const addDays = (date: string, days: number): string => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

const weekdayOf = (date: string): number => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};

export const isTradingDay = (market: string, date: string, calendarOverride?: MarketCalendar | null): boolean => {
  const calendar = calendarOverride === undefined ? MARKET_CALENDARS[market] : calendarOverride;
  if (!calendar || !isIsoDate(date)) return false;
  return !calendar.weekend.includes(weekdayOf(date)) && !calendar.holidays.has(date);
};

/** 下一個應更新時點：交易日的收盤＋發布寬限。缺日曆回 null（呼叫端須保守處理）。 */
export function nextExpectedUpdateUtc(market: string, tradeDate: string, calendarOverride?: MarketCalendar | null): Date | null {
  const calendar = calendarOverride === undefined ? MARKET_CALENDARS[market] : calendarOverride;
  if (!calendar || !isIsoDate(tradeDate)) return null;
  for (let step = 1; step <= 10; step += 1) {
    const candidate = addDays(tradeDate, step);
    if (!isTradingDay(market, candidate, calendar)) continue;
    const close = zonedToUtc(calendar.timeZone, candidate, calendar.closeLocalMinutes);
    return close ? new Date(close.getTime() + MARKET_PUBLISH_GRACE_MS) : null;
  }
  return null;
}

/** 最近一個「收盤已過」的交易日；用於區分收盤與歷史。 */
export function latestCompletedSession(market: string, now: Date, calendarOverride?: MarketCalendar | null): string | null {
  const calendar = calendarOverride === undefined ? MARKET_CALENDARS[market] : calendarOverride;
  if (!calendar) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: calendar.timeZone }).format(now);
  for (let step = 0; step <= 10; step += 1) {
    const candidate = addDays(today, -step);
    if (!isTradingDay(market, candidate, calendar)) continue;
    const close = zonedToUtc(calendar.timeZone, candidate, calendar.closeLocalMinutes);
    if (close && close.getTime() <= now.getTime()) return candidate;
  }
  return null;
}

export type TrustedTimeInput = {
  market: string;
  tradeDate?: string | null;
  quoteTime?: string | null;
  calendar?: MarketCalendar | null;
};

/**
 * 解析可信行情時間：帶時區的 `quote_time` 優先，否則 `trade_date`＋該市場當地收盤。
 * 寫入端與判定端共用此函式，避免出現兩套保留時鐘。
 */
export function trustedQuoteInstant(input: TrustedTimeInput): Date | null {
  const calendar = input.calendar === undefined ? MARKET_CALENDARS[input.market] : input.calendar;
  if (!calendar) return null;
  if (hasExplicitOffset(input.quoteTime)) {
    const parsed = new Date(input.quoteTime as string);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  if (isIsoDate(input.tradeDate)) return marketCloseUtc(input.market, input.tradeDate as string, calendar);
  return null;
}

/**
 * 寫入端契約：短期行情 `expires_at` ＝ 可信行情時間 ＋ `MARKET_RETENTION_DAYS`（UTC ISO）。
 * 此值是「最後仍保留的瞬間」（RC2 凍結政策：剛好 168 小時仍保留，僅 >168h 才超期），
 * 因此消費端必須以嚴格 `<` 比較（`now > expires_at` 才算逾期），不可用 `<=`。
 * 缺可信時間回 null，寫入端應拒收該列，**不得**改用 `fetched_at` 充當保留時鐘。
 */
export function shorttermExpiresAt(input: TrustedTimeInput): string | null {
  const trusted = trustedQuoteInstant(input);
  return trusted ? new Date(trusted.getTime() + MARKET_RETENTION_MS).toISOString() : null;
}

export type FreshnessInput = {
  market: string;
  session?: string | null;
  tradeDate?: string | null;
  quoteTime?: string | null;
  now: Date;
  /** 已驗證假日表（`calendarWithHolidays`）；未提供時採 `MARKET_CALENDARS` 的週末規則。 */
  calendar?: MarketCalendar | null;
};

export type FreshnessResult = {
  state: FreshnessState;
  kind: QuoteKind;
  ageHours: number | null;
  trustedInstant: string | null;
  retentionDeadline: string | null;
  nextExpectedUpdate: string | null;
  calendar: CalendarCoverage;
  reason?: string;
};

const unknown = (kind: QuoteKind, reason: string, calendar: CalendarCoverage): FreshnessResult => ({
  state: "unknown",
  kind,
  ageHours: null,
  trustedInstant: null,
  retentionDeadline: null,
  nextExpectedUpdate: null,
  calendar,
  reason,
});

const kindOf = (session: string | null | undefined, tradeDate: string | null, market: string, now: Date, ageMs: number | null, calendar: MarketCalendar | null): QuoteKind => {
  if (session === "intraday") {
    return ageMs !== null && ageMs <= MARKET_REALTIME_WINDOW_MS ? "realtime" : "delayed";
  }
  const latest = latestCompletedSession(market, now, calendar);
  if (!latest || !tradeDate) return "close";
  return tradeDate >= latest ? "close" : "historical";
};

/**
 * 判定單列行情的時效。
 * 可信時間優先取帶時區的 quote_time；否則用 trade_date＋該市場收盤（當地→UTC）。
 * 未來時間、缺可信時間、缺日曆一律回 unknown，不假裝新鮮。
 * 假日表未建置時，過了預期更新時點也只回 unknown：無法區分「來源漏更」與「當日休市」，不宣稱逾期。
 */
export function assessQuoteFreshness(input: FreshnessInput): FreshnessResult {
  const { market, session, tradeDate, quoteTime, now } = input;
  const calendar = input.calendar === undefined ? MARKET_CALENDARS[market] : input.calendar;
  const coverage: CalendarCoverage = !calendar ? "none" : calendar.holidays.size > 0 ? "weekend_and_holidays" : "weekend_only";
  if (!calendar) return unknown("historical", `缺 ${market || "未知市場"} 的來源日曆`, "none");

  const trusted = trustedQuoteInstant({ market, tradeDate, quoteTime, calendar });
  if (!trusted) return unknown("historical", "沒有可信行情時間", coverage);

  const ageMs = now.getTime() - trusted.getTime();
  const kind = kindOf(session, tradeDate ?? null, market, now, ageMs, calendar);
  const retentionDeadline = new Date(trusted.getTime() + MARKET_RETENTION_MS);
  const nextExpected = nextExpectedUpdateUtc(market, tradeDate ?? "", calendar);
  const base = {
    kind,
    ageHours: Math.round((ageMs / 3_600_000) * 100) / 100,
    trustedInstant: trusted.toISOString(),
    retentionDeadline: retentionDeadline.toISOString(),
    nextExpectedUpdate: nextExpected ? nextExpected.toISOString() : null,
    calendar: coverage,
  };

  if (ageMs < -MARKET_CLOCK_TOLERANCE_MS) {
    return { ...base, state: "unknown", reason: "行情時間晚於目前時鐘，無法判定時效" };
  }
  // 邊界含等號：剛好 168 小時仍算保留期內。
  if (ageMs > MARKET_RETENTION_MS) {
    return { ...base, state: "expired", reason: `行情已超過 ${MARKET_RETENTION_DAYS} 天保留期` };
  }
  if (!nextExpected) {
    return { ...base, state: "unknown", reason: "缺下一個更新時點，無法判定是否已逾期" };
  }
  if (now.getTime() > nextExpected.getTime()) {
    if (coverage !== "weekend_and_holidays") {
      return { ...base, state: "unknown", reason: "已過預期更新時點，但缺國定假日日曆，無法區分休市或漏更" };
    }
    return { ...base, state: "stale", reason: "已過預期更新時點，保留但標為過期資料" };
  }
  return { ...base, state: "fresh" };
}

/** 區塊層級：取最差狀態（expired > stale > unknown > fresh）。 */
export function summarizeFreshness(results: readonly FreshnessResult[]): FreshnessState | null {
  if (results.length === 0) return null;
  const rank: Record<FreshnessState, number> = { fresh: 0, unknown: 1, stale: 2, expired: 3 };
  return results.reduce<FreshnessState>((worst, item) => (rank[item.state] > rank[worst] ? item.state : worst), "fresh");
}
