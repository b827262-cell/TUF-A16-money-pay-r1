"use client";

import { PieChart as PieChartIcon } from "lucide-react";
import {
  Cell,
  Pie,
  PieChart as RechartsPieChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import {
  aggregateCostByCategory,
  aggregateCostByRiskReward,
  type CostAllocationPosition,
  type CostAllocationSlice,
} from "@/lib/portfolio-analytics";

const CHART_COLORS = ["#173b5f", "#e06342", "#137b63", "#b27b57", "#7c6c9c", "#c8a951", "#6c8b9b"];
const money = new Intl.NumberFormat("zh-TW", { style: "currency", currency: "TWD", maximumFractionDigits: 0 });

type PortfolioCostChartsProps = {
  positions: CostAllocationPosition[];
  totalCostBasisTwd: number;
};

type CostTooltipProps = {
  active?: boolean;
  payload?: { payload?: CostAllocationSlice }[];
};

function CostTooltip({ active, payload }: CostTooltipProps) {
  const slice = payload?.[0]?.payload;
  if (!active || !slice) return null;

  return (
    <div className="cost-tooltip">
      <b>{slice.label}</b>
      <span>
        {money.format(slice.value)} · {slice.percentage.toFixed(2)}%
      </span>
      <span>{slice.positionCount} 筆持倉</span>
    </div>
  );
}

function CostBreakdown({ data }: { data: CostAllocationSlice[] }) {
  return (
    <ul className="cost-breakdown">
      {data.map((item, index) => {
        const color = CHART_COLORS[index % CHART_COLORS.length];
        return (
          <li key={item.key}>
            <div className="cost-breakdown-label">
              <i style={{ background: color }} />
              <span>
                <b>{item.label}</b>
                <small>{item.positionCount} 筆持倉</small>
              </span>
            </div>
            <strong>
              {money.format(item.value)}
              <small>{item.percentage.toFixed(2)}%</small>
            </strong>
            <span className="cost-breakdown-bar" aria-hidden="true">
              <i style={{ width: `${Math.min(100, Math.max(0, item.percentage))}%`, background: color }} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function CostPie({
  data,
  title,
  totalCostBasisTwd,
}: {
  data: CostAllocationSlice[];
  title: string;
  totalCostBasisTwd: number;
}) {
  const hasCost = data.some((item) => item.value > 0);
  const positionCount = data.reduce((sum, item) => sum + item.positionCount, 0);

  return (
    <article className="cost-chart-card">
      <div className="cost-chart-heading">
        <div>
          <h3>{title}</h3>
          <p>按總投資成本計算</p>
        </div>
        <span>{data.length} 類</span>
      </div>
      {hasCost ? (
        <div className="cost-chart-content">
          <div className="cost-pie" aria-label={`${title}圓餅圖`}>
            <ResponsiveContainer width="100%" height={220}>
              <RechartsPieChart>
                <Pie
                  data={data}
                  dataKey="value"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius={56}
                  outerRadius={84}
                  paddingAngle={2}
                  stroke="#ffffff"
                  strokeWidth={2}
                >
                  {data.map((item, index) => (
                    <Cell key={item.key} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip content={<CostTooltip />} />
              </RechartsPieChart>
            </ResponsiveContainer>
            <div className="cost-pie-center">
              <small>總投資成本</small>
              <b>{money.format(totalCostBasisTwd)}</b>
              <em>{positionCount} 筆持倉</em>
            </div>
          </div>
          <CostBreakdown data={data} />
        </div>
      ) : (
        <div className="cost-chart-empty">
          <PieChartIcon />
          <b>尚無可分配的成本</b>
          <span>總成本為 0 時，比例安全顯示為 0%。</span>
          <CostBreakdown data={data} />
        </div>
      )}
    </article>
  );
}

export function PortfolioCostCharts({ positions, totalCostBasisTwd }: PortfolioCostChartsProps) {
  const categoryData = aggregateCostByCategory(positions, totalCostBasisTwd);
  const riskData = aggregateCostByRiskReward(positions, totalCostBasisTwd);

  return (
    <section className="paper-card cost-visualization-card" aria-labelledby="cost-visualization-title">
      <div className="section-title">
        <div>
          <span className="kicker">COST ALLOCATION</span>
          <h2 id="cost-visualization-title">投資比重與風險集中度</h2>
        </div>
        <span className="section-icon" aria-hidden="true">
          <PieChartIcon />
        </span>
      </div>
      <p className="cost-visualization-intro">以持倉成本占目前總投資成本的比例呈現；風險圖只採用既有官方 RR 等級，未定義資料不做推測。</p>
      <div className="cost-chart-grid">
        <CostPie data={categoryData} title="依分類的成本占比" totalCostBasisTwd={totalCostBasisTwd} />
        <CostPie data={riskData} title="依風險報酬等級 RR 的成本占比" totalCostBasisTwd={totalCostBasisTwd} />
      </div>
    </section>
  );
}
