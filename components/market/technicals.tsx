"use client";

import { useEffect, useState } from "react";
import { searchResearchInstruments } from "@/lib/research-market";

type Delivery = {
  mode: "historical" | "close" | "delayed" | "real_time" | "snapshot";
  delayMinutes: number | null;
  tradeDate: string;
  quoteTime: string | null;
  fetchedAt: string | null;
  source: string;
  price: number;
};

type Analysis = {
  close: Delivery | null;
  intraday: Delivery | null;
  technicals: {
    asOf: string; from: string; lastClose: string | null; observations: number; observationsInWindow: number;
    windowStartsWithinAvailableHistory: boolean; conflictingDates: string[];
    drawdown: { percentage: number; peakDate: string; troughDate: string } | null;
    rsi14: number | null;
    macd: { line: number; signal: number; histogram: number } | null;
  } | null;
  institutional: { source: string; investorType: string; scope: string; dates: string[]; netTwd: number | null }[];
  basis: { tradeDate: string; quoteTime: string; points: number; spotSource: string; futuresSource: string } | null;
};

const labels = { historical: "歷史快照", close: "收盤", delayed: "延遲快照", real_time: "即時來源快照", snapshot: "盤中快照（無法確認即時性）" };
const instruments = searchResearchInstruments("");
const number = (value: number) => value.toLocaleString("zh-TW", { maximumFractionDigits: 2 });

function QuoteStatus({ quote }: { quote: Delivery }) {
  return <p className="text-sm">
    <strong>{labels[quote.mode]}</strong>{quote.delayMinutes !== null ? `（來源標示 ${quote.delayMinutes} 分鐘）` : ""}
    {` · ${number(quote.price)} 點 · ${quote.tradeDate} · ${quote.source}`}
    {quote.quoteTime && <span> · 報價時間 {quote.quoteTime}</span>}
    {quote.fetchedAt && <span> · 擷取時間 {quote.fetchedAt}</span>}
  </p>;
}

export function MarketTechnicals({ date, revision }: { date: string; revision: number }) {
  const [symbol, setSymbol] = useState("TAIEX");
  const key = `${symbol}|${date}|${revision}`;
  const [state, setState] = useState<{ key: string; data: Analysis | null } | null>(null);

  useEffect(() => {
    const relay = new AbortController();
    const params = new URLSearchParams({ symbol });
    if (date) params.set("date", date);
    fetch(`/api/market/analysis?${params}`, { cache: "no-store", signal: relay.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("行情研究讀取失敗");
        const data = await response.json() as Analysis;
        if (!relay.signal.aborted) setState({ key, data });
      })
      .catch(() => { if (!relay.signal.aborted) setState({ key, data: null }); });
    return () => relay.abort();
  }, [date, key, symbol]);

  const current = state?.key === key ? state : null;
  const data = current?.data;
  const technicals = data?.technicals;
  return <section className="mk-card mt-5" aria-labelledby="market-technicals-title">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 id="market-technicals-title" className="text-lg font-semibold">行情狀態與技術指標</h2>
      <label className="flex items-center gap-2 text-sm">分析標的
        <select className="mk-btn" value={symbol} onChange={(event) => setSymbol(event.target.value)}>
          {instruments.map((item) => <option key={item.symbol} value={item.symbol}>{item.name}</option>)}
        </select>
      </label>
    </div>
    {!current && <p role="status">讀取技術資料中…</p>}
    {current && !data && <p role="alert">無法讀取技術資料。</p>}
    {data && <div className="space-y-3">
      {data.close ? <QuoteStatus quote={data.close} /> : <p>無可用的已驗證收盤。</p>}
      {data.intraday ? <QuoteStatus quote={data.intraday} /> : <p>無已驗證的盤中即時或延遲資料。</p>}
      <dl className="grid gap-3 sm:grid-cols-3">
        <div><dt>近三個月收盤最大回撤</dt><dd>{technicals?.drawdown ? `${number(technicals.drawdown.percentage)}%（${technicals.drawdown.peakDate} → ${technicals.drawdown.troughDate}）` : "資料不足或有衝突"}</dd></div>
        <div><dt>RSI（14）</dt><dd>{technicals?.rsi14 != null ? number(technicals.rsi14) : "資料不足或有衝突"}</dd></div>
        <div><dt>MACD（12, 26, 9）</dt><dd>{technicals?.macd ? `${number(technicals.macd.line)}／訊號 ${number(technicals.macd.signal)}／柱值 ${number(technicals.macd.histogram)}` : "資料不足或有衝突"}</dd></div>
      </dl>
      {technicals && <p className="text-sm">{technicals.from}～{technicals.asOf} 有 {technicals.observationsInWindow} 筆可用收盤，最近收盤日 {technicals.lastClose ?? "未知"}。{technicals.windowStartsWithinAvailableHistory ? "" : "資料起始晚於視窗起點。"}指數收盤回撤與投組市值回撤採不同口徑。</p>}
      <p>台指近月期現價差：{data.basis ? `${number(data.basis.points)} 點（期貨減現貨，${data.basis.quoteTime}，${data.basis.futuresSource}／${data.basis.spotSource}）` : "缺少同交易日、同時段且同時點的現貨／近月期貨報價。"}</p>
      <h3 className="font-semibold">法人近五個已發布交易日</h3>
      <ul className="space-y-1 text-sm">
        {data.institutional.length === 0 && <li>無已驗證資料。</li>}
        {data.institutional.map((item) => <li key={JSON.stringify([item.source, item.scope, item.investorType])}>
          {`${item.investorType} · ${item.source} · ${item.scope} · ${item.netTwd === null ? "不足五日或有衝突" : `${number(item.netTwd)} 元`}`}
        </li>)}
      </ul>
    </div>}
  </section>;
}
