"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarDays, ChevronDown, FileSpreadsheet, Landmark, Search, X } from "lucide-react";
import type { PortfolioAsOf } from "@/lib/portfolio";
import { fromPosition, inScope, kindLabel, ratio, readAssetCsv, sumKnown, totalPnl, type Holding, type Scope } from "@/lib/holding-analysis";
import "./analysis.css";

const digits = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 });
const decimals = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 4 });
const paint = ["#214a65", "#d77753", "#418479", "#be9c5d", "#838c9a"];
const valueOf = (n: number | null) => n === null ? "—" : digits.format(n);
const signed = (n: number | null) => n === null ? "—" : (n > 0 ? "+" : "") + valueOf(n);
const percent = (n: number | null) => n === null ? "—" : n.toFixed(2) + "%";
const tone = (n: number | null) => n === null || n === 0 ? "" : n > 0 ? "a-gain" : "a-loss";
const scopes = [{ value: "all", name: "全部資產" }, { value: "fund", name: "基金" }, { value: "securities", name: "股票與 ETF" }] as const;
type Snapshot = { rows: Holding[]; date: string; dates: string[] };
type Sort = "value" | "pnl" | "rate" | "loss";

function allocation(rows: Holding[], dimension: "category" | "kind" | "risk") {
  const groups = new Map<string, number>();
  for (const row of rows) {
    const key = dimension === "kind" ? kindLabel[row.kind] : dimension === "risk" ? row.risk || "未提供等級" : row.category;
    groups.set(key, (groups.get(key) || 0) + row.value);
  }
  const entries = [...groups].sort((a, b) => b[1] - a[1]);
  if (entries.length > 5) {
    return [...entries.slice(0, 4), ["其餘類別", entries.slice(4).reduce((sum, [, value]) => sum + value, 0)] as [string, number]];
  }
  return entries;
}

function Breakdown({ rows, scope, value }: { rows: Holding[]; scope: Scope; value: number }) {
  const [byRisk, setByRisk] = useState(false);
  const dimension = scope !== "fund" ? "kind" : byRisk ? "risk" : "category";
  const entries = allocation(rows, dimension);
  let offset = 0;
  const canChart = value > 0 && entries.every(([, v]) => v >= 0);
  const stops = canChart ? entries.map(([, v], i) => {
    const start = offset;
    offset += v / value * 100;
    return `${paint[i]} ${start}% ${offset}%`;
  }) : [];
  return <section className="a-card a-break">
    <div className="a-card-head"><h2>市值配置</h2>
      {scope === "fund" ? <select aria-label="基金配置分類" value={dimension} onChange={e => setByRisk(e.target.value === "risk")}>
        <option value="category">基金類別</option><option value="risk">RR 等級</option>
      </select> : <span>依資產類別</span>}
    </div>
    <div className="a-break-body">
      <div className="a-ring" aria-hidden="true" style={{background: canChart ? `conic-gradient(${stops.join(", ")})` : "#dce1e2"}}>
        <div><b>{rows.length}</b><small>筆明細</small></div>
      </div>
      <ul>{entries.map(([label, amount], i) => <li key={i}>
        <i style={{background:paint[i]}} /><span>{label}</span><b>{percent(ratio(amount,value))}</b>
      </li>)}{!entries.length && <li>尚無配置資料</li>}</ul>
    </div>
  </section>;
}

function Detail({ row }: { row: Holding }) {
  const items = [
    ["資產類別", kindLabel[row.kind]], ["配置分類", row.category], ["資料來源", row.source || "未提供"],
    ["估值日期", row.date || "未提供"], ["持有單位／股數", row.units === null ? "—" : decimals.format(row.units)],
    ["淨值／市價", row.price === null ? "—" : decimals.format(row.price)], ["計價幣別", row.currency || "未提供"],
    ["投資成本（TWD）", valueOf(row.cost)], ["帳面損益（TWD）", signed(row.pricePnl)], ["已登錄配息（TWD）", valueOf(row.dividend)],
    ...(row.kind === "fund" ? [["風險報酬等級", row.risk || "未提供"]] : []),
    ...(row.status ? [["更新狀態", row.status]] : []),
  ];
  return <dl className="a-detail">{items.map(([k,v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

function Holdings({ rows, groupValue, scope }: { rows: Holding[]; groupValue: number; scope: Scope }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("value");
  const [expanded, setExpanded] = useState("");
  const [kind, setKind] = useState("");
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = rows.filter(p => (!kind || p.kind === kind) && (p.name + " " + p.code).toLocaleLowerCase().includes(needle));
    const metric = (p: Holding) => sort === "value" ? p.value : sort === "rate" ? ratio(totalPnl(p), p.cost) : totalPnl(p);
    return matches.sort((a,b) => {
      const x = metric(a), y = metric(b);
      if (x === y) return a.name.localeCompare(b.name,"zh-Hant");
      if (x === null) return 1;
      if (y === null) return -1;
      return sort === "loss" ? x-y : y-x;
    });
  }, [rows, query, sort, kind]);
  return <section className="a-card a-holdings">
    <div className="a-hold-head"><div><h2>持倉明細</h2><small>顯示 {visible.length} / {rows.length} 筆 · 金額單位 TWD</small></div>
      <div className="a-tools">
        <label className="a-search"><Search size={16}/><input aria-label="搜尋持倉名稱或代碼" placeholder="搜尋名稱或代碼" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        {scope === "securities" && <select aria-label="證券類型" value={kind} onChange={e=>setKind(e.target.value)}>
          <option value="">全部證券</option><option value="stock">股票</option><option value="etf">ETF</option><option value="security">待細分</option>
        </select>}
        <select aria-label="持倉排序" value={sort} onChange={e=>setSort(e.target.value as Sort)}>
          <option value="value">市值由高至低</option><option value="pnl">含息損益由高至低</option>
          <option value="loss">含息損益由低至高</option><option value="rate">含息報酬率由高至低</option>
        </select>
      </div>
    </div>
    <table className="a-table"><thead><tr><th>標的名稱／代碼</th><th>參考市值</th><th className="a-wide">組內占比</th><th className="a-wide">含息損益</th><th>含息報酬率</th></tr></thead>
    <tbody>{visible.map(p => {
      const pnl = totalPnl(p), rate = ratio(pnl,p.cost), open = expanded === p.id;
      return <Fragment key={p.id}><tr>
        <td><button className="a-row-toggle" aria-expanded={open} onClick={()=>setExpanded(open ? "" : p.id)}>
          <ChevronDown size={16} className={open ? "a-flip" : ""}/><span><b>{p.name}</b><small>{[p.code,kindLabel[p.kind]].filter(Boolean).join(" · ")}</small></span></button></td>
        <td>{valueOf(p.value)}</td><td className="a-wide">{percent(ratio(p.value,groupValue))}</td>
        <td className={"a-wide " + tone(pnl)}>{signed(pnl)}</td><td className={tone(rate)}>{percent(rate)}</td>
      </tr>{open && <tr><td colSpan={5} className="a-expanded"><div className="a-mini">組內占比 {percent(ratio(p.value,groupValue))}　含息損益 {signed(pnl)} TWD</div><Detail row={p}/></td></tr>}</Fragment>;
    })}</tbody></table>
    {!visible.length && <p className="a-empty">{rows.length ? "沒有符合條件的持倉。" : "這個分類目前沒有持倉。"}</p>}
  </section>;
}

export default function Analysis() {
  const [scope, setScope] = useState<Scope>("all");
  const [date, setDate] = useState("");
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [local, setLocal] = useState<{ rows: Holding[]; name: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [fileError, setFileError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  function refresh(nextDate: string) {
    setDate(nextDate);
    setRevision((value) => value + 1);
    setBusy(true);
    setError("");
  }
  useEffect(() => {
    const ctl = new AbortController();
    async function load() {
      const r = await fetch("/api/portfolio" + (date ? "?asOf="+encodeURIComponent(date) : ""), { cache:"no-store", signal:ctl.signal });
      if (!r.ok) throw new Error("無法讀取站內持倉。");
      const data: PortfolioAsOf & {availableDates: string[]} = await r.json();
      if (!ctl.signal.aborted) setSnapshot({ rows: data.positions.map(fromPosition), date: data.dataAsOf || "", dates: data.availableDates });
    }
    load().catch(() => { if (!ctl.signal.aborted) setError("無法讀取站內持倉，請重試或開啟全資產 CSV。"); }).finally(() => { if (!ctl.signal.aborted) setBusy(false); });
    return () => ctl.abort();
  }, [date,revision]);
  async function openFile(file?: File) {
    if (!file) return;
    try { const rows = readAssetCsv(await file.text()); setLocal({ rows, name: file.name }); setFileError(""); }
    catch(e) { setFileError(e instanceof Error ? e.message : "無法讀取檔案"); }
  }
  const holdings = local?.rows || snapshot?.rows || [];
  const rows = holdings.filter(p=>inScope(p,scope));
  const value = rows.reduce((s,p)=>s+p.value,0);
  const cost = sumKnown(rows.map(p=>p.cost)), pnl = sumKnown(rows.map(totalPnl));
  const rate = ratio(pnl,cost);
  const showData = Boolean(local || (!error && !busy && snapshot));
  const activeName = scopes.find(o=>o.value===scope)!.name;
  return <main className="a-page">
    <header className="a-top"><div><Link className="a-logo" href="/"><span className="brand-mark">薪</span><strong>連薪總署</strong></Link><span className="a-divider"></span><span>投資資料工作站</span></div><Link className="a-home" href="/">返回總覽</Link></header>
    <div className="a-container"><div className="a-heading"><div><h1>基金・股票與 ETF 分析</h1><p>檢視持倉配置、損益與配息。</p></div>
      <button className="a-file" onClick={()=>input.current?.click()}><FileSpreadsheet size={18}/>開啟全資產 CSV</button>
      <input hidden ref={input} type="file" accept=".csv,text/csv" onChange={e=>{void openFile(e.target.files?.[0]);e.target.value="";}}/>
    </div>
    {fileError && <p className="a-error" role="alert">{fileError}</p>}
    <div className="a-nav"><div className="a-segments" aria-label="資產檢視">{scopes.map(o=><button key={o.value} aria-pressed={scope===o.value} onClick={()=>setScope(o.value)}>{o.name}</button>)}</div>
      {local ? <div className="a-local"><span title={local.name}>本機 · {local.name}</span><button onClick={()=>{setLocal(null);setFileError("");}} aria-label="關閉 CSV 並返回站內持倉"><X size={16}/></button></div> :
      <label className="a-date"><CalendarDays size={16}/><span>站內批次</span><select aria-label="站內持倉批次日期" value={date} onChange={e=>refresh(e.target.value)}>
        <option value="">最新{snapshot?.date ? " · "+snapshot.date : ""}</option>{snapshot?.dates.map(d=><option key={d} value={d}>{d}</option>)}
      </select></label>}
    </div>
    {!showData ? <section className="a-card a-empty" role="status">{error ? <>{error} <button className="a-retry" onClick={()=>refresh(date)}>重新讀取</button></> : "正在讀取持倉…"}</section> :
    <><div className="a-cards">
      <section className="a-book"><div className="a-book-head"><span><Landmark size={19}/>{activeName}參考市值</span><strong>TWD</strong></div>
        <div className="a-value">{valueOf(value)}</div>
        <div className="a-book-foot"><div><span>投資成本</span><b>{valueOf(cost)}</b></div><div><span>含息損益</span><b>{signed(pnl)}</b></div><div><span>含息報酬率</span><b>{percent(rate)}</b></div></div>
      </section>
      <Breakdown rows={rows} scope={scope} value={value}/>
    </div>
    <Holdings key={[scope,local?.name || "db",date,revision].join("|")} scope={scope} rows={rows} groupValue={value}/>
    <details className="a-notes"><summary>計算方式與資料範圍</summary>
      <p>含息損益＝參考市值－投資成本＋已登錄配息。組合報酬率以合計含息損益除以合計成本計算。缺少必要資料或分母為零時，報酬率顯示「—」。券商資料可能未包含歷史配息。</p>
      <p>組內占比依上方資產檢視計算。逐筆估值日期可在標的明細查看。舊證券資料若缺乏可辨識的類型或代碼，會列在「證券待細分」。開啟的全資產 CSV 僅供這次瀏覽使用。</p>
    </details></>}
    </div></main>;
}
