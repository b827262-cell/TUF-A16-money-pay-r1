import type { SnapshotRow } from "./market-readonly";

type Close = { date: string; price: number };

function threeMonthsBefore(date: string) {
  const end = new Date(`${date}T00:00:00Z`);
  const start = new Date(end);
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - 3);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(end.getUTCDate(), lastDay));
  return start.toISOString().slice(0, 10);
}

function drawdown(points: Close[]) {
  if (points.length < 2) return null;
  let peak = points[0];
  let result = { percentage: 0, peakDate: peak.date, troughDate: peak.date };
  for (const row of points) {
    if (row.price > peak.price) peak = row;
    const percentage = (1 - row.price / peak.price) * 100;
    if (percentage > result.percentage) result = { percentage, peakDate: peak.date, troughDate: row.date };
  }
  return result;
}

function rsi(prices: number[]) {
  const period = 14;
  if (prices.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let index = 1; index < prices.length; index += 1) {
    const delta = prices[index] - prices[index - 1];
    const up = Math.max(0, delta);
    const down = Math.max(0, -delta);
    if (index <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain += (up - gain) / period;
      loss += (down - loss) / period;
    }
  }
  return gain + loss === 0 ? 50 : 100 * gain / (gain + loss);
}

function ema(values: number[], period: number) {
  if (values.length < period) return [];
  let average = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const results = [average];
  const weight = 2 / (period + 1);
  for (const value of values.slice(period)) {
    average += weight * (value - average);
    results.push(average);
  }
  return results;
}

function macd(prices: number[]) {
  if (prices.length < 34) return null;
  const fast = ema(prices, 12).slice(14);
  const slow = ema(prices, 26);
  const line = slow.map((value, index) => fast[index] - value);
  const signal = ema(line, 9).at(-1)!;
  const current = line.at(-1)!;
  return { line: current, signal, histogram: current - signal };
}

export function closeTechnicals(rows: SnapshotRow[], symbol: string, source: string, scope: unknown, asOf: string) {
  const dates = new Map<string, number>();
  const conflicting = new Set<string>();
  for (const row of rows) {
    if (row.symbol !== symbol || row.source !== source || row.scope !== scope || row.session !== "close" || row.trade_date > asOf || typeof row.price !== "number" || row.price <= 0) continue;
    const previous = dates.get(row.trade_date);
    if (previous !== undefined && previous !== row.price) conflicting.add(row.trade_date);
    dates.set(row.trade_date, row.price);
  }
  const closes = [...dates].filter(([date]) => !conflicting.has(date)).sort(([a], [b]) => a.localeCompare(b)).map(([date, price]) => ({ date, price }));
  const from = threeMonthsBefore(asOf);
  const window = closes.filter(({ date }) => date >= from);
  const prices = closes.map(({ price }) => price);
  return {
    symbol, source, asOf, from, earliestClose: closes[0]?.date ?? null, lastClose: closes.at(-1)?.date ?? null,
    observations: closes.length, observationsInWindow: window.length, conflictingDates: [...conflicting].sort(),
    windowStartsWithinAvailableHistory: (closes[0]?.date ?? "9999-99-99") <= from,
    drawdown: [...conflicting].some((date) => date >= from) ? null : drawdown(window),
    rsi14: conflicting.size ? null : rsi(prices), macd: conflicting.size ? null : macd(prices),
  };
}

export function matchedTaiwanBasis(rows: SnapshotRow[], through: string | null) {
  const byInstant = new Map<string, { spot: SnapshotRow[]; futures: SnapshotRow[]; instant: number }>();
  for (const row of rows) {
    if (through && row.trade_date !== through || row.symbol !== "TAIEX" && row.symbol !== "TX_FRONT") continue;
    if (row.session !== "intraday" && row.session !== "close") continue;
    if (typeof row.price !== "number" || row.price <= 0 || typeof row.quote_time !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/.test(row.quote_time)) continue;
    const instant = Date.parse(row.quote_time);
    if (!Number.isFinite(instant)) continue;
    const key = JSON.stringify([row.trade_date, row.session, instant]);
    const group = byInstant.get(key) ?? { spot: [], futures: [], instant };
    group[row.symbol === "TAIEX" ? "spot" : "futures"].push(row);
    byInstant.set(key, group);
  }
  const matched = [...byInstant.values()].filter(({ spot, futures }) => spot.length === 1 && futures.length === 1).sort((a, b) => b.instant - a.instant)[0];
  if (!matched) return null;
  const [spot] = matched.spot;
  const [future] = matched.futures;
  return { tradeDate: spot.trade_date, quoteTime: new Date(matched.instant).toISOString(), session: spot.session, points: Number(future.price) - Number(spot.price), spotSource: spot.source, futuresSource: future.source };
}

export function institutionalFiveDay(rows: SnapshotRow[], selected: Record<string, unknown>, through: string | null) {
  const dates = new Set<string>();
  const amounts = new Map<string, number>();
  const ambiguous = new Set<string>();
  for (const row of rows) {
    if (row.source !== selected.source || row.scope !== selected.scope || through && row.trade_date > through) continue;
    dates.add(row.trade_date);
    if (row.investor_type !== selected.investor_type || typeof row.net_twd !== "number") continue;
    const value = amounts.get(row.trade_date);
    if (value !== undefined && value !== row.net_twd) ambiguous.add(row.trade_date);
    amounts.set(row.trade_date, row.net_twd);
  }
  const lastFive = [...dates].sort().slice(-5);
  const complete = lastFive.length === 5 && lastFive.every((date) => amounts.has(date) && !ambiguous.has(date));
  return { dates: lastFive, netTwd: complete ? lastFive.reduce((sum, date) => sum + amounts.get(date)!, 0) : null };
}
