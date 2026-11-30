"use client";

// V23 RC：季度獲利面板。只打同站 /api/market/earnings（唯讀快照），不接外部憑證或 feed。
import { useState } from "react";

type EarningsRow = {
  fiscal_year: number;
  fiscal_quarter: number;
  period_start: string;
  period_end: string;
  filing_date: string;
  net_income: number;
  diluted_eps: number;
  currency: string;
  source: string;
  source_url: string | null;
  availability: "available";
};

type EarningsResponse = {
  status: "ok" | "unavailable";
  symbol: string;
  asOf: string | null;
  currencies?: string[];
  count?: number;
  reason?: string;
  rows?: EarningsRow[];
};

const num = (v: number) => v.toLocaleString("zh-TW", { maximumFractionDigits: 2 });

export function EarningsPanel() {
  const [symbol, setSymbol] = useState("");
  const [asOf, setAsOf] = useState("");
  const [result, setResult] = useState<EarningsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function search(nextSymbol: string, nextAsOf: string) {
    const target = nextSymbol.trim();
    if (target === "") {
      setError("請輸入精確標的代碼，例如 AAPL。");
      setResult(null);
      return;
    }
    setBusy(true);
    setError("");
    setResult(null);
    const controller = new AbortController();
    try {
      const params = new URLSearchParams({ symbol: target });
      if (nextAsOf) params.set("as_of", nextAsOf);
      const response = await fetch(`/api/market/earnings?${params.toString()}`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) {
        let message = "無法讀取季度獲利，請重試。";
        try { const body = await response.json(); if (body?.error) message = String(body.error); } catch { /* keep default */ }
        throw new Error(message);
      }
      const data = (await response.json()) as EarningsResponse;
      setResult(data);
      setSymbol(target);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "無法讀取季度獲利，請重試。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="paper-card">
      <h3 className="section-title !mb-1"><span className="kicker">EARNINGS</span><span className="text-sm text-[var(--ink-muted)]">單季已驗證獲利（唯讀快照）</span></h3>
      <p className="text-xs text-[var(--ink-muted)]">
        精確標的＋申報日截止查詢：只列單季（全年／YTD 累計不入快照）、截止日後申報的財報不可見、
        幣別逐列標示不轉換、缺值不猜補。無資料時明示 unavailable。
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          search(symbol, asOf);
        }}
      >
        <label htmlFor="earnings-symbol" className="text-[var(--ink-muted)]">標的</label>
        <input
          id="earnings-symbol" type="text" value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          placeholder="例如 AAPL"
          className="w-32 rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 font-mono"
        />
        <label htmlFor="earnings-as-of" className="text-[var(--ink-muted)]">申報日截止</label>
        <input
          id="earnings-as-of" type="date" value={asOf}
          onChange={(e) => setAsOf(e.target.value)}
          className="rounded-lg border border-[var(--line)] bg-white px-2 py-1.5"
        />
        <button type="submit" className="rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 font-semibold" disabled={busy}>查詢</button>
      </form>

      {busy && <p className="mt-3 text-sm text-[var(--ink-muted)]" role="status">載入季度獲利中…</p>}
      {error && (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{error}</p>
      )}
      {!busy && !error && result && result.status === "unavailable" && (
        <p className="mt-3 rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-sm text-[var(--ink-muted)]" role="status">
          unavailable：{result.symbol}{result.asOf ? `（截止 ${result.asOf}）` : ""}——{result.reason}
        </p>
      )}
      {!busy && !error && result?.status === "ok" && (
        <div className="mt-3">
          <p className="text-xs text-[var(--ink-muted)]">
            {result.symbol}：{result.count} 筆單季{result.currencies && result.currencies.length > 1 ? `；注意含多幣別（${result.currencies.join("、")}），未合併` : `；幣別 ${result.currencies?.join("、") ?? "—"}`}
            {result.asOf ? `；申報日截止 ${result.asOf}` : ""}
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--line)] text-left text-xs text-[var(--ink-muted)]">
                  <th scope="col" className="py-1.5 pr-3">會計年度／季</th>
                  <th scope="col" className="py-1.5 pr-3">期間</th>
                  <th scope="col" className="py-1.5 pr-3">申報日</th>
                  <th scope="col" className="py-1.5 pr-3 text-right">當期淨利</th>
                  <th scope="col" className="py-1.5 pr-3 text-right">稀釋 EPS</th>
                  <th scope="col" className="py-1.5 pr-3">幣別</th>
                  <th scope="col" className="py-1.5">官方來源</th>
                </tr>
              </thead>
              <tbody>
                {result.rows?.map((row) => (
                  <tr key={`${row.fiscal_year}-Q${row.fiscal_quarter}-${row.period_end}-${row.filing_date}`} className="border-b border-[var(--line)]/60">
                    <td className="py-1.5 pr-3 font-mono">{row.fiscal_year} Q{row.fiscal_quarter}</td>
                    <td className="py-1.5 pr-3 font-mono text-xs">{row.period_start} ~ {row.period_end}</td>
                    <td className="py-1.5 pr-3 font-mono text-xs">{row.filing_date}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{num(row.net_income)}</td>
                    <td className="py-1.5 pr-3 text-right font-mono">{num(row.diluted_eps)}</td>
                    <td className="py-1.5 pr-3 font-mono text-xs">{row.currency}</td>
                    <td className="py-1.5">
                      {row.source_url
                        ? <a className="text-[var(--navy)] underline underline-offset-2" href={row.source_url} target="_blank" rel="noreferrer">{row.source}</a>
                        : <span>{row.source}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
