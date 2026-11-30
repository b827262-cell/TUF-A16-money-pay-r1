// V22 風險與情境頁 server shell：歷史風險走 /mcp get_portfolio_risk，情境走 /api/portfolio＋純函式；皆唯讀。
import Link from "next/link";
import { ScenarioClient } from "@/components/scenario/scenario-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "風險與情境｜連薪總署" };

export default function ScenarioPage() {
  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">薪</span>
          <div>
            <strong className="brand-name">連薪總署</strong>
            <small className="brand-sub">SCENARIO LAB</small>
          </div>
        </div>
        <Link href="/" className="analysis-entry">返回總覽</Link>
      </header>
      <div style={{ width: "min(92%, 1180px)", margin: "0 auto", padding: "28px 0 56px" }}>
        <div style={{ marginBottom: 20 }}>
          <h1 style={{ margin: 0, fontSize: "clamp(1.7rem, 3vw, 2.6rem)" }}>投組風險與情境試算</h1>
          <p style={{ margin: "8px 0 0", color: "#586a75" }}>
            歷史風險（集中度、快照回撤）來自唯讀 MCP；情境損益以唯讀持倉與手動假設衝擊計算。皆為靜態觀測，不預測價格、不構成交易建議。
          </p>
        </div>
        <ScenarioClient />
      </div>
    </main>
  );
}
