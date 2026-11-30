"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MarketTechnicals } from "./technicals";

type Row = Record<string, unknown>;
type Section = {
  status: "ok" | "partial" | "unavailable";
  asOf: string | null;
  unit: string;
  missing: string[];
  rows: Row[];
  reason?: string;
  freshness?: string | null;
  retentionDays?: number | null;
  expiredRows?: number;
};
type Overview = { date: string | null; indices: Section; institutional: Section; futures: Section; vix: Section };

const symbolNames: Record<string, string> = {
  TAIEX: "台灣加權", N225: "日經 225", KOSPI: "韓國 KOSPI", SSE: "上證指數", HSI: "香港恆生",
  SPX: "S&P 500", IXIC: "那斯達克綜合", DJI: "道瓊工業", VIX: "美國 VIX", TAVIX: "台指 VIX",
};
const investorNames: Record<string, string> = {
  foreign: "外資及陸資", trust: "投信", dealer: "自營商", dealer_self: "自營商自行",
  dealer_hedge: "自營商避險", total: "合計",
};
const scopeNames: Record<string, string> = {
  twse_bfi82u_block_fx: "含鉅額與外幣換算",
  twse_bfi82u_no_block_fx: "不含鉅額與外幣成交",
  twse_bfi82u_no_block_fx_excl_trust_omnibus: "不含鉅額、外幣成交及投信綜合帳戶",
  all_contract_months: "全契約月份",
};
const productNames: Record<string, string> = { TX: "台指期", MX: "小台指期", MTX: "微型台指期" };
const statusLabel = { ok: "資料完整", partial: "部分資料", unavailable: "無資料" } as const;
const freshnessLabel = (value?: string | null) =>
  value === "fresh" ? "新鮮" : value === "stale" ? "過期資料" : value === "expired" ? "已超期" : value === "unknown" ? "無法判定" : "—";

const num = (v: unknown, digits = 0) =>
  typeof v === "number" && Number.isFinite(v)
    ? v.toLocaleString("zh-TW", { maximumFractionDigits: digits, minimumFractionDigits: digits })
    : "—";
const text = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
const isSafeUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\//i.test(v);

function Source({ source, url }: { source: unknown; url: unknown }) {
  const label = text(source);
  if (label === "—") return <>—</>;
  return isSafeUrl(url) ? (
    <a className="mk-source" href={url} target="_blank" rel="noreferrer">{label}</a>
  ) : (
    <span>{label}</span>
  );
}

async function fetchOverview(date: string, signal?: AbortSignal): Promise<Overview> {
  const url = "/api/market/overview" + (date ? "?date=" + encodeURIComponent(date) : "");
  const r = await fetch(url, { cache: "no-store", signal });
  if (!r.ok) {
    let message = "無法讀取市場資料，請重試。";
    try { const p = await r.json(); if (p?.error) message = String(p.error); } catch { /* keep default */ }
    throw new Error(message);
  }
  return r.json();
}

function SectionCard({ title, section, children }: { title: string; section: Section; children: ReactNode }) {
  return (
    <section className="mk-card">
      <header className="mk-card-head">
        <h2>{title}</h2>
        <span className={`mk-status mk-status-${section.status}`}>{statusLabel[section.status]}</span>
      </header>
      <div className="mk-meta">
        <span>資料日 <b>{section.asOf ?? "—"}</b></span>
        <span>單位 <b>{section.unit || "—"}</b></span>
        <span>時效 <b className={section.freshness === "stale" || section.freshness === "expired" ? "mk-missing" : undefined}>{freshnessLabel(section.freshness)}</b></span>
        {typeof section.retentionDays === "number" && <span>保留 <b>{section.retentionDays} 天</b></span>}
        {section.missing.length > 0 && <span className="mk-missing">缺值：{section.missing.join("、")}</span>}
      </div>
      {section.reason && <p className="mk-reason">{section.reason}</p>}
      {section.rows.length ? (
        <div className="mk-table-wrap"><table className="mk-table">{children}</table></div>
      ) : (
        <p className="mk-empty">此來源目前沒有可顯示的資料。</p>
      )}
    </section>
  );
}

function QuoteRows({ section }: { section: Section }) {
  return <>
    <thead><tr><th>標的</th><th>價格</th><th>漲跌幅</th><th>交易日</th><th>時區</th><th>來源</th></tr></thead>
    <tbody>{section.rows.map((r, i) => {
      const symbol = text(r.symbol);
      const pct = typeof r.change_pct === "number" ? r.change_pct : null;
      return <tr key={`${symbol}-${i}`}>
        <th scope="row">{symbolNames[symbol] ?? symbol}{symbol !== "—" ? <small>{symbol}</small> : null}</th>
        <td>{num(r.price, 2)}</td>
        <td className={pct === null ? "" : pct >= 0 ? "mk-up" : "mk-down"}>{pct === null ? "—" : num(pct, 2) + "%"}</td>
        <td>{text(r.trade_date)}</td>
        <td>{text(r.timeZone)}</td>
        <td><Source source={r.source} url={r.source_url} /></td>
      </tr>;
    })}</tbody>
  </>;
}

function InstitutionalRows({ section }: { section: Section }) {
  return <>
    <thead><tr><th>法人</th><th>口徑</th><th>買進（TWD）</th><th>賣出（TWD）</th><th>買賣超（TWD）</th><th>交易日</th><th>來源</th></tr></thead>
    <tbody>{section.rows.map((r, i) => {
      const investor = text(r.investor_type);
      const net = typeof r.net_twd === "number" ? r.net_twd : null;
      return <tr key={`${investor}-${text(r.scope)}-${i}`}>
        <th scope="row">{investorNames[investor] ?? investor}</th>
        <td>{scopeNames[text(r.scope)] ?? text(r.scope)}</td>
        <td>{num(r.buy_twd)}</td>
        <td>{num(r.sell_twd)}</td>
        <td className={net === null ? "" : net >= 0 ? "mk-up" : "mk-down"}>{num(net)}</td>
        <td>{text(r.trade_date)}</td>
        <td><Source source={r.source} url={r.source_url} /></td>
      </tr>;
    })}</tbody>
  </>;
}

function FuturesRows({ section }: { section: Section }) {
  return <>
    <thead><tr><th>商品</th><th>法人</th><th>口徑</th><th>多方</th><th>空方</th><th>淨口數</th><th>交易日</th><th>來源</th></tr></thead>
    <tbody>{section.rows.map((r, i) => {
      const product = text(r.product_code);
      const investor = text(r.investor_type);
      const net = typeof r.net_oi === "number" ? r.net_oi : null;
      return <tr key={`${product}-${investor}-${text(r.scope)}-${i}`}>
        <th scope="row">{productNames[product] ?? product}</th>
        <td>{investorNames[investor] ?? investor}</td>
        <td>{scopeNames[text(r.scope)] ?? text(r.scope)}</td>
        <td>{num(r.long_oi)}</td>
        <td>{num(r.short_oi)}</td>
        <td className={net === null ? "" : net >= 0 ? "mk-up" : "mk-down"}>{num(net)}</td>
        <td>{text(r.trade_date)}</td>
        <td><Source source={r.source} url={r.source_url} /></td>
      </tr>;
    })}</tbody>
  </>;
}

export function MarketDashboard() {
  const [dateInput, setDateInput] = useState("");
  const [appliedDate, setAppliedDate] = useState("");
  const [data, setData] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  function reload(date: string) {
    setAppliedDate(date);
    setRevision((value) => value + 1);
    setBusy(true);
    setError("");
    setData(null);
  }

  useEffect(() => {
    const controller = new AbortController();
    fetchOverview(appliedDate, controller.signal)
      .then((d) => { if (!controller.signal.aborted) setData(d); })
      .catch((e) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "無法讀取市場資料，請重試。"); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [appliedDate, revision]);

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateInput);
  return <>
    <div className="mk-controls">
      <form className="mk-date-form" onSubmit={(e) => { e.preventDefault(); if (dateInput === "" || validDate) reload(dateInput); else setError("日期格式需要 YYYY-MM-DD"); }}>
        <label htmlFor="mk-date">交易日</label>
        <input id="mk-date" type="date" value={dateInput} onChange={(e) => setDateInput(e.target.value)} />
        <button className="mk-btn" type="submit">查詢</button>
        <button className="mk-btn mk-btn-ghost" type="button" onClick={() => { setDateInput(""); reload(""); }} disabled={!dateInput && !appliedDate}>回到最新</button>
      </form>
      <p className="mk-hint">留空或按「回到最新」顯示各來源最新已驗證資料；指定日期只顯示同交易日。</p>
    </div>
    <MarketTechnicals date={appliedDate} revision={revision} />
    {busy && <section className="mk-card mk-status-card" role="status">載入市場資料中…</section>}
    {!busy && error && <section className="mk-card mk-error" role="alert">
      {error} <button className="mk-btn mk-btn-ghost" onClick={() => reload(appliedDate)}>重新讀取</button>
    </section>}
    {!busy && !error && data && <>
      <p className="mk-asof">查詢日期：{data.date ?? "最新"}（各列顯示實際交易日，序列可跨交易日）</p>
      <div className="mk-grid">
        <SectionCard title="主要指數" section={data.indices}><QuoteRows section={data.indices} /></SectionCard>
        <SectionCard title="法人現貨買賣超" section={data.institutional}><InstitutionalRows section={data.institutional} /></SectionCard>
        <SectionCard title="台指期未平倉" section={data.futures}><FuturesRows section={data.futures} /></SectionCard>
        <SectionCard title="波動率指數" section={data.vix}><QuoteRows section={data.vix} /></SectionCard>
      </div>
      <details className="mk-notes">
        <summary>資料口徑與來源說明</summary>
        <p>指數與 VIX 僅收盤序列；法人買賣超單位為 TWD，期貨為口數。不同交易日、時區與口徑不會合併加總；缺值以「—」或缺值清單標示。</p>
        <p>來源連結僅接受 http/https；其餘情況顯示純文字來源名稱。</p>
      </details>
    </>}
  </>;
}
