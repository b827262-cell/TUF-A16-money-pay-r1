"use client";

import { useState } from "react";

const indices = [
  { name: "日本・日經225", symbol: "INDEX:NKY", yahoo: "^N225" },
  { name: "韓國・KOSPI", symbol: "KRX:KOSPI", yahoo: "^KS11" },
  { name: "香港・恆生指數", symbol: "INDEX:HSI", yahoo: "^HSI" },
] as const;

const config = {
  colorTheme: "light", dateRange: "1D", locale: "zh_TW",
  width: "100%", height: 440, showChart: true, showSymbolLogo: true,
  isTransparent: false,
  tabs: [{ title: "亞洲主要指數", symbols: indices.map(i => ({ s: i.symbol, d: i.name })) }],
};

// External JavaScript runs only inside an opaque-origin sandbox.
// Never pass holdings, session details or user-specific information into this document.
const widgetDocument = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font:14px system-ui,sans-serif;background:white}.tradingview-widget-copyright{font-size:12px;text-align:center}</style></head>
<body><div class="tradingview-widget-container"><div class="tradingview-widget-container__widget"></div>
<div class="tradingview-widget-copyright"><a href="https://www.tradingview.com/markets/indices/" target="_blank" rel="noopener noreferrer">TradingView</a> 提供行情</div>
<script async src="https://s3.tradingview.com/external-embedding/embed-widget-market-overview.js">${JSON.stringify(config)}</script>
</div></body></html>`;

export function AsiaMarketDashboard() {
  const [enabled, setEnabled] = useState(false);
  const [reload, setReload] = useState(0);
  return (
    <section className="paper-card" aria-labelledby="asia-market-title" style={{ marginBottom: 16 }}>
      <div className="section-title">
        <div><span>ASIA MARKET WATCH</span><h2 id="asia-market-title">亞洲股市行情</h2></div>
        <button type="button" className="rounded-md border px-3 py-2 text-sm"
          onClick={() => { if (enabled) setReload(v => v + 1); else setEnabled(true); }}>
          {enabled ? "重新載入行情" : "載入行情"}
        </button>
      </div>
      <p className="text-sm text-muted-foreground mb-3">
        資料由 <a className="underline" href="https://www.tradingview.com/markets/indices/" target="_blank" rel="noopener noreferrer">TradingView</a> 提供，可能為延遲或收盤報價；實際更新時間依來源為準，不保證即時。
        若行情未顯示，可使用下方 Yahoo 股市連結交叉查詢。此區不影響庫存估值。
      </p>
      {enabled ? (
        <iframe key={reload} title="亞洲主要指數行情及走勢"
          sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer"
          srcDoc={widgetDocument} style={{ width: "100%", height: 480, border: 0 }} />
      ) : (
        <p className="text-sm mb-3">按「載入行情」啟用外部行情服務；不會傳送投資庫存資料。</p>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {indices.map(i => (
          <a key={i.yahoo} className="rounded-md border p-3 text-sm underline"
            href={`https://tw.stock.yahoo.com/quote/${encodeURIComponent(i.yahoo)}`}
            target="_blank" rel="noopener noreferrer">{i.name}｜Yahoo 股市報價 ↗</a>
        ))}
      </div>
    </section>
  );
}
