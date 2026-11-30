import { MARKET_INDEX_SYMBOLS } from "./market-mcp";
import { isValidIsoDate } from "./market-readonly";

export const RESEARCH_SYMBOLS = [...MARKET_INDEX_SYMBOLS, "VIX", "TAVIX"] as const;
export type ResearchSymbol = (typeof RESEARCH_SYMBOLS)[number];
export const WATCHLIST_LIMIT = 8;

const catalogue: Record<ResearchSymbol, { name: string; market: string; aliases: string[] }> = {
  TAIEX: { name: "台灣加權指數", market: "台灣", aliases: ["台股", "臺股", "加權", "TWII"] },
  N225: { name: "日經 225", market: "日本", aliases: ["日股", "Nikkei", "NKY"] },
  KOSPI: { name: "韓國綜合股價指數", market: "韓國", aliases: ["韓股", "KS11"] },
  SSE: { name: "上證綜合指數", market: "中國", aliases: ["陸股", "上海", "Shanghai"] },
  HSI: { name: "恒生指數", market: "香港", aliases: ["恆生", "港股", "Hang Seng"] },
  SPX: { name: "S&P 500", market: "美國", aliases: ["美股", "標普", "SP500"] },
  IXIC: { name: "那斯達克綜合指數", market: "美國", aliases: ["納斯達克", "NASDAQ", "NASDAQCOM"] },
  DJI: { name: "道瓊工業平均指數", market: "美國", aliases: ["道瓊", "Dow Jones", "DJIA"] },
  VIX: { name: "美國 VIX", market: "美國", aliases: ["恐慌指數", "Cboe"] },
  TAVIX: { name: "台指選擇權波動率指數", market: "台灣", aliases: ["台灣 VIX", "台指 VIX", "恐慌指數"] },
};

export type ResearchInstrument = { symbol: ResearchSymbol; name: string; market: string };
export type ResearchQuote = {
  symbol: ResearchSymbol;
  tradeDate: string;
  price: number | null;
  changePct: number | null;
  source: string;
  sourceUrl: string | null;
  timeZone: string | null;
};

const lookupText = (value: string) => value.normalize("NFKC").trim().toUpperCase();
const finiteNumber = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

function toResearchSymbol(value: unknown): ResearchSymbol | null {
  if (typeof value !== "string") return null;
  const symbol = lookupText(value);
  return Object.hasOwn(catalogue, symbol) ? symbol as ResearchSymbol : null;
}

export function searchResearchInstruments(query: string): ResearchInstrument[] {
  const terms = lookupText(query).split(/\s+/).filter(Boolean);
  return RESEARCH_SYMBOLS.flatMap((symbol) => {
    const { name, market, aliases } = catalogue[symbol];
    const searchText = lookupText([symbol, name, market, ...aliases].join(" "));
    return terms.every((term) => searchText.includes(term)) ? [{ symbol, name, market }] : [];
  });
}

export function normalizeResearchWatchlist(value: unknown): ResearchSymbol[] {
  if (!Array.isArray(value)) return [];
  const results = new Set<ResearchSymbol>();
  for (const entry of value) {
    const symbol = toResearchSymbol(entry);
    if (symbol) results.add(symbol);
    if (results.size === WATCHLIST_LIMIT) break;
  }
  return [...results];
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

type MarketOverview = { indices?: { rows?: unknown[] }; vix?: { rows?: unknown[] } };

export function readResearchQuotes(overview: MarketOverview | null | undefined): Partial<Record<ResearchSymbol, ResearchQuote>> {
  const quotes: Partial<Record<ResearchSymbol, ResearchQuote>> = {};
  for (const block of [overview?.indices, overview?.vix]) {
    if (!Array.isArray(block?.rows)) continue;
    for (const entry of block.rows) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const row = entry as Record<string, unknown>;
      const symbol = toResearchSymbol(row.symbol);
      if (!symbol || !isValidIsoDate(row.trade_date) || typeof row.source !== "string" || !row.source.trim()) continue;
      const current = quotes[symbol];
      if (current && current.tradeDate >= row.trade_date) continue;
      quotes[symbol] = {
        symbol,
        tradeDate: row.trade_date,
        price: finiteNumber(row.price),
        changePct: finiteNumber(row.change_pct),
        source: row.source,
        sourceUrl: httpUrl(row.source_url),
        timeZone: typeof row.timeZone === "string" ? row.timeZone : null,
      };
    }
  }
  return quotes;
}

type ChangeComparison =
  | { ok: true; date: string; differencePctPoints: number }
  | { ok: false; reason: string };

export function compareResearchChanges(first: ResearchQuote | undefined, second: ResearchQuote | undefined): ChangeComparison {
  if (!first || !second) return { ok: false, reason: "缺少可比較的收盤資料。" };
  if (first.symbol === second.symbol) return { ok: false, reason: "請選擇兩個不同標的。" };
  if (first.tradeDate !== second.tradeDate) return { ok: false, reason: "兩筆收盤的交易日不同。" };
  if (first.changePct === null || second.changePct === null) return { ok: false, reason: "缺少收盤漲跌幅。" };
  const differencePctPoints = first.changePct - second.changePct;
  if (!Number.isFinite(differencePctPoints)) return { ok: false, reason: "這組收盤漲跌幅無法計算。" };
  return { ok: true, date: first.tradeDate, differencePctPoints };
}
