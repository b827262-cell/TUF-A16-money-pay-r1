import Link from "next/link";
import { EarningsPanel } from "@/components/research/earnings";
import { ResearchDashboard } from "@/components/research/dashboard";

export const dynamic = "force-dynamic";
export const metadata = { title: "投資研究｜連薪總署" };

export default function ResearchPage() {
  return (
    <main className="app-shell min-h-screen pb-12">
      <header className="topbar">
        <Link href="/" className="brand">
          <span className="brand-mark">薪</span>
          <span>
            <strong className="brand-name">連薪總署</strong>
            <small className="brand-sub">INVESTMENT LEDGER</small>
          </span>
        </Link>
        <Link href="/" className="text-sm underline underline-offset-4">投資庫存</Link>
      </header>
      <div className="workspace mx-auto max-w-6xl">
        <div className="section-title">
          <div>
            <span className="kicker">MARKET RESEARCH</span>
            <h2>投資研究</h2>
            <p className="mt-2 text-sm text-[var(--ink-muted)]">追蹤支援的指數與 VIX 收盤資料，選兩個標的比較同交易日漲跌幅差；另可查詢標的的已驗證單季獲利與官方申報連結。僅顯示已驗證公開資料。</p>
          </div>
        </div>
        <ResearchDashboard />
        <div className="mt-6">
          <EarningsPanel />
        </div>
      </div>
    </main>
  );
}
