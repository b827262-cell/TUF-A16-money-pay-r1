import Link from "next/link";
import { ExposureDashboard } from "@/components/exposure/dashboard";

export const dynamic = "force-dynamic";
export const metadata = { title: "投組曝險｜連薪總署" };

export default function ExposurePage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">薪</span>
          <strong className="text-sm">連薪總署</strong>
          <span className="text-muted-foreground">/</span>
          <span className="text-sm text-muted-foreground">投資資料工作站</span>
        </div>
        <nav className="flex items-center gap-3 text-sm">
          <Link className="text-muted-foreground hover:text-foreground" href="/analysis">
            持倉分析
          </Link>
          <Link className="text-muted-foreground hover:text-foreground" href="/market">
            市場資訊
          </Link>
          <Link className="hover:underline" href="/">
            返回總覽
          </Link>
        </nav>
      </header>

      <div className="mb-6">
        <h1 className="text-xl font-semibold">投組曝險</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          依資產類型、投資區域與計價幣別彙總 TWD 市值，並分列 ETF 已揭露與未知部位。所有數字皆為站內唯讀計算。
        </p>
      </div>

      <ExposureDashboard />
    </main>
  );
}
