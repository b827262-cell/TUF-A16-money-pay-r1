import Link from "next/link";
import "./market.css";
import { MarketDashboard } from "@/components/market/dashboard";

export const dynamic = "force-dynamic";
export const metadata = { title: "市場資訊｜連薪總署" };

export default function MarketPage() {
  return (
    <main className="mk-page">
      <header className="mk-top">
        <div className="mk-brand">
          <span className="brand-mark">薪</span>
          <strong>連薪總署</strong>
          <span className="mk-divider" aria-hidden="true" />
          <span>投資資料工作站</span>
        </div>
        <Link className="mk-home" href="/">返回總覽</Link>
      </header>
      <div className="mk-container">
        <div className="mk-heading">
          <div>
            <h1>市場資訊</h1>
            <p>指數、法人動向、台指期與波動率的唯讀公開行情。</p>
          </div>
        </div>
        <MarketDashboard />
      </div>
    </main>
  );
}
