"use client";

import { useEffect, useMemo, useState } from "react";
import {
  RESEARCH_SYMBOLS, WATCHLIST_LIMIT, searchResearchInstruments, normalizeResearchWatchlist,
  readResearchQuotes, compareResearchChanges,
  type ResearchSymbol, type ResearchQuote,
} from "@/lib/research-market";

const STORAGE_KEY = "lianxin-research-watchlist-v1";
const instruments = searchResearchInstruments("");
const instrumentOf = (symbol: string) => instruments.find((i) => i.symbol === symbol);

const num = (v: number | null, digits = 2) =>
  v === null ? "—" : v.toLocaleString("zh-TW", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const signedPct = (v: number | null) => v === null ? "—" : (v > 0 ? "+" : "") + num(v) + "%";
const freshnessLabel = (value?: string | null) =>
  value === "fresh" ? "新鮮" : value === "stale" ? "過期資料" : value === "expired" ? "已超期" : value === "unknown" ? "無法判定" : "—";

type Block = { status?: string; rows?: unknown[]; freshness?: string | null; retentionDays?: number | null };
type Overview = { date?: string | null; indices?: Block; institutional?: Block; futures?: Block; vix?: Block };

async function fetchOverview(date: string, signal?: AbortSignal) {
  const url = "/api/market/overview" + (date ? "?date=" + encodeURIComponent(date) : "");
  const r = await fetch(url, { cache: "no-store", signal });
  if (!r.ok) {
    let message = "無法讀取市場資料，請重試。";
    try { const p = await r.json(); if (p?.error) message = String(p.error); } catch { /* keep default */ }
    throw new Error(message);
  }
  return r.json() as Promise<Overview>;
}

function QuoteCard({ symbol, quote, onRemove }: { symbol: ResearchSymbol; quote: ResearchQuote | undefined; onRemove: () => void }) {
  const info = instrumentOf(symbol);
  return (
    <article className="paper-card !p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <strong className="font-serif text-lg">{info?.name ?? symbol}</strong>
          <span className="ml-2 text-xs text-[var(--ink-muted)]">{info?.market ?? ""} · {symbol}</span>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${quote ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-600"}`}>
          {quote ? "有資料" : "缺資料"}
        </span>
      </div>
      {quote ? (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
          <div><dt className="text-xs text-[var(--ink-muted)]">收盤價</dt><dd className="font-mono text-base">{num(quote.price)}</dd></div>
          <div><dt className="text-xs text-[var(--ink-muted)]">漲跌幅</dt><dd className={`font-mono text-base ${quote.changePct === null ? "" : quote.changePct >= 0 ? "text-emerald-700" : "text-red-700"}`}>{signedPct(quote.changePct)}</dd></div>
          <div><dt className="text-xs text-[var(--ink-muted)]">交易日</dt><dd className="font-mono">{quote.tradeDate}</dd></div>
          <div><dt className="text-xs text-[var(--ink-muted)]">時區</dt><dd>{quote.timeZone ?? "—"}</dd></div>
          <div className="col-span-2"><dt className="text-xs text-[var(--ink-muted)]">來源</dt><dd>
            {quote.sourceUrl ? <a className="text-[var(--navy)] underline underline-offset-2" href={quote.sourceUrl} target="_blank" rel="noreferrer">{quote.source}</a> : <span>{quote.source}</span>}
          </dd></div>
        </dl>
      ) : (
        <p className="mt-3 text-sm text-[var(--ink-muted)]">此標的在目前資料中沒有可用收盤紀錄。</p>
      )}
      <button type="button" aria-label={`移除 ${info?.name ?? symbol}`} onClick={onRemove}
        className="mt-3 rounded border border-[var(--line)] bg-white px-2 py-1 text-xs text-[var(--ink-muted)] hover:text-red-700">
        移除
      </button>
    </article>
  );
}

export function ResearchDashboard() {
  const [watchlist, setWatchlist] = useState<ResearchSymbol[] | null>(null);
  const [query, setQuery] = useState("");
  const [dateInput, setDateInput] = useState("");
  const [appliedDate, setAppliedDate] = useState("");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [compareA, setCompareA] = useState("");
  const [compareB, setCompareB] = useState("");
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      let list: ResearchSymbol[] = [];
      try { list = normalizeResearchWatchlist(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")); } catch { /* Storage may be disabled. */ }
      setWatchlist(list);
      setCompareA((a) => a || list[0] || "");
      setCompareB((b) => b || list[1] || "");
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!watchlist) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(watchlist)); } catch { /* Keep the in-memory list usable. */ }
  }, [watchlist]);

  function reload(date: string) {
    setAppliedDate(date);
    setRevision((value) => value + 1);
    setBusy(true);
    setError("");
    setOverview(null);
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchOverview(appliedDate, controller.signal)
      .then((d) => { if (!controller.signal.aborted) setOverview(d); })
      .catch((e) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "無法讀取市場資料，請重試。"); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [appliedDate, revision]);

  const quotes = useMemo(() => readResearchQuotes(overview), [overview]);
  const results = useMemo(() => {
    const q = query.trim();
    return q ? searchResearchInstruments(q) : [];
  }, [query]);
  const add = (symbol: ResearchSymbol) =>
    setWatchlist((list) => list && !list.includes(symbol) && list.length < WATCHLIST_LIMIT ? [...list, symbol] : list);
  const remove = (symbol: ResearchSymbol) =>
    setWatchlist((list) => list?.filter((s) => s !== symbol) ?? list);
  const full = (watchlist?.length ?? 0) >= WATCHLIST_LIMIT;

  const quoteA = compareA ? quotes[compareA as ResearchSymbol] : undefined;
  const quoteB = compareB ? quotes[compareB as ResearchSymbol] : undefined;
  const comparison = compareA && compareB ? compareResearchChanges(quoteA, quoteB) : null;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateInput);

  return (
    <div className="space-y-6">
      <section className="paper-card">
        <h3 className="section-title !mb-3"><span className="kicker">WATCHLIST</span><span className="text-sm text-[var(--ink-muted)]">已追蹤 {watchlist?.length ?? 0} / {WATCHLIST_LIMIT}</span></h3>
        <label htmlFor="research-search" className="text-sm font-semibold">搜尋標的</label>
        <input
          id="research-search" type="search" value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="名稱、代碼或別名，例如「納斯達克」「VIX」「台股」"
          className="mt-1 w-full rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm"
        />
        {query.trim() !== "" && (
          <ul className="mt-2 divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] bg-white">
            {results.length === 0 && <li className="px-3 py-2 text-sm text-[var(--ink-muted)]">沒有符合的支援標的。</li>}
            {results.map((item) => {
              const added = watchlist?.includes(item.symbol) ?? false;
              return (
                <li key={item.symbol} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span><strong>{item.name}</strong> <span className="text-[var(--ink-muted)]">{item.market} · {item.symbol}</span></span>
                  <button
                    type="button" className="rounded border border-[var(--line)] px-2.5 py-1 text-xs font-semibold disabled:opacity-40"
                    disabled={added || full} onClick={() => add(item.symbol)}
                  >{added ? "已追蹤" : full ? "已滿" : "加入"}</button>
                </li>
              );
            })}
          </ul>
        )}
        {watchlist === null ? (
          <p className="mt-4 text-sm text-[var(--ink-muted)]" role="status">正在讀取追蹤清單…</p>
        ) : watchlist.length === 0 ? (
          <p className="mt-4 text-sm text-[var(--ink-muted)]">尚未追蹤標的，請先搜尋加入。追蹤清單只保存在此瀏覽器。</p>
        ) : (
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            {watchlist.map((symbol) => (
              <li key={symbol}>
                <QuoteCard symbol={symbol} quote={quotes[symbol]} onRemove={() => remove(symbol)} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="paper-card">
        <h3 className="section-title !mb-3"><span className="kicker">COMPARE</span><span className="text-sm text-[var(--ink-muted)]">同交易日漲跌幅差（百分點）</span></h3>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">標的 A
            <select value={compareA} onChange={(e) => setCompareA(e.target.value)} className="rounded-lg border border-[var(--line)] bg-white px-2 py-1.5">
              <option value="">選擇標的</option>
              {RESEARCH_SYMBOLS.map((s) => <option key={s} value={s}>{instrumentOf(s)?.name ?? s}（{s}）</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">標的 B
            <select value={compareB} onChange={(e) => setCompareB(e.target.value)} className="rounded-lg border border-[var(--line)] bg-white px-2 py-1.5">
              <option value="">選擇標的</option>
              {RESEARCH_SYMBOLS.map((s) => <option key={s} value={s}>{instrumentOf(s)?.name ?? s}（{s}）</option>)}
            </select>
          </label>
        </div>
        <div className="mt-3 rounded-lg border border-[var(--line)] bg-white px-4 py-3 text-sm" role="status">
          {!compareA || !compareB ? <span className="text-[var(--ink-muted)]">請選擇兩個不同標的。</span>
            : busy ? <span className="text-[var(--ink-muted)]">載入中…</span>
            : error ? <span className="text-red-700">{error}</span>
            : comparison?.ok ? (
              <span>
                {instrumentOf(compareA)?.name ?? compareA} 與 {instrumentOf(compareB)?.name ?? compareB} 於 <b className="font-mono">{comparison.date}</b> 的漲跌幅相差{" "}
                <b className={`font-mono text-base ${comparison.differencePctPoints >= 0 ? "text-emerald-700" : "text-red-700"}`}>{signedPct(comparison.differencePctPoints)}</b>
              </span>
            ) : <span className="text-[var(--ink-muted)]">{comparison && !comparison.ok ? comparison.reason : "等待資料…"}</span>}
        </div>
      </section>

      <section className="paper-card">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="section-title !mb-1"><span className="kicker">DATA</span><span className="text-sm text-[var(--ink-muted)]">查詢日期：{appliedDate || "最新（公告值）"}</span></h3>
            <p className="text-xs text-[var(--ink-muted)]">留空查詢各來源最新已驗證收盤；指定日期只取同交易日。異日或缺資料不產生比較。</p>
          </div>
          <form className="flex items-center gap-2 text-sm" onSubmit={(e) => {
            e.preventDefault();
            if (dateInput === "" || validDate) reload(dateInput); else setError("日期格式需要 YYYY-MM-DD");
          }}>
            <label htmlFor="research-date" className="text-[var(--ink-muted)]">交易日</label>
            <input id="research-date" type="date" value={dateInput} onChange={(e) => setDateInput(e.target.value)} className="rounded-lg border border-[var(--line)] bg-white px-2 py-1.5" />
            <button type="submit" className="rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 font-semibold">查詢</button>
            <button type="button" className="rounded-lg px-2 py-1.5 text-[var(--navy)] underline underline-offset-2 disabled:opacity-40" disabled={!dateInput && !appliedDate}
              onClick={() => { setDateInput(""); reload(""); }}>回到最新</button>
          </form>
        </div>
        {busy && <p className="mt-3 text-sm text-[var(--ink-muted)]" role="status">載入市場資料中…</p>}
        {!busy && error && (
          <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
            {error} <button type="button" className="ml-2 font-semibold underline" onClick={() => reload(appliedDate)}>重新讀取</button>
          </p>
        )}
        {!busy && !error && overview && (
          <p className="mt-3 text-xs text-[var(--ink-muted)]">
            來源狀態：指數 {overview.indices?.status ?? "—"}、法人 {overview.institutional?.status ?? "—"}、期貨 {overview.futures?.status ?? "—"}、VIX {overview.vix?.status ?? "—"}
            {overview.date ? `；查詢日期 ${overview.date}` : ""}
          </p>
        )}
        {!busy && !error && overview && (
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            時效：指數 {freshnessLabel(overview.indices?.freshness)}、法人 {freshnessLabel(overview.institutional?.freshness)}、期貨 {freshnessLabel(overview.futures?.freshness)}、VIX {freshnessLabel(overview.vix?.freshness)}
            {overview.indices?.retentionDays ? `；保留 ${overview.indices.retentionDays} 天` : ""}
          </p>
        )}
      </section>
    </div>
  );
}
