// V22 情境損益：純函式、靜態假設衝擊。未含資金流、匯率未建模；不預測價格、不建議交易。
export type ScenarioGroup = {
  key: string;
  marketValueTwd: number;
  impactPct?: number | null;
};

export type ScenarioGroupEstimate = {
  key: string;
  marketValueTwd: number;
  impactPct: number | null;
  estimatedPnlTwd: number | null;
};

export type ScenarioImpactResult = {
  dimension: string;
  groups: ScenarioGroupEstimate[];
  totals: {
    groupCount: number;
    usableSampleCount: number;
    totalMarketValueTwd: number;
    coveredMarketValueTwd: number;
    uncoveredMarketValueTwd: number;
    coveredRatio: number | null;
    estimatedPnlTwd: number | null;
  };
  gaps: string[];
  limitations: string[];
};

const MIN_IMPACT_PCT = -100;

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function estimateScenarioImpact(input: { dimension: string; groups: readonly ScenarioGroup[] }): ScenarioImpactResult {
  const dimension = typeof input.dimension === "string" && input.dimension.trim() ? input.dimension.trim() : (() => { throw new Error("dimension 必須是非空字串"); })();
  const seen = new Set<string>();
  const estimates: ScenarioGroupEstimate[] = [];
  let total = 0;
  let covered = 0;
  let estimatedSum = 0;
  let coveredCount = 0;

  for (const group of input.groups) {
    if (typeof group.key !== "string" || group.key.trim() === "") throw new Error("分組 key 必須是非空字串");
    const key = group.key.trim();
    if (seen.has(key)) throw new Error(`分組 ${key} 重複：同一分類維度必須互斥`);
    seen.add(key);
    if (!isFiniteNumber(group.marketValueTwd) || group.marketValueTwd < 0) {
      throw new Error(`分組 ${key} 市值必須是有限非負數（TWD）`);
    }
    const hasImpact = group.impactPct !== undefined && group.impactPct !== null;
    if (hasImpact && (!isFiniteNumber(group.impactPct) || (group.impactPct as number) < MIN_IMPACT_PCT)) {
      throw new Error(`分組 ${key} 衝擊百分比必須是有限數且下限 −100%（支援 0、正值與負值）`);
    }
    total += group.marketValueTwd;
    if (hasImpact) {
      const impact = group.impactPct as number;
      const pnl = group.marketValueTwd * (impact / 100);
      covered += group.marketValueTwd;
      estimatedSum += pnl;
      coveredCount += 1;
      estimates.push({ key, marketValueTwd: group.marketValueTwd, impactPct: impact, estimatedPnlTwd: pnl });
    } else {
      estimates.push({ key, marketValueTwd: group.marketValueTwd, impactPct: null, estimatedPnlTwd: null });
    }
  }

  const uncovered = total - covered;
  const gaps: string[] = [];
  if (coveredCount === 0 && input.groups.length > 0) gaps.push("沒有任何分組設定衝擊，不提供估計損益（不視為 0）");
  for (const e of estimates) {
    if (e.impactPct === null) {
      const share = total > 0 ? `、佔 ${(e.marketValueTwd / total) * 100}%` : "";
      gaps.push(`未設定衝擊：${e.key}（市值 ${e.marketValueTwd} TWD${share}，不計入估計）`);
    }
  }
  if (total === 0 && input.groups.length > 0) gaps.push("總市值為 0，覆蓋比率以 null 表示而非 0%");

  return {
    dimension,
    groups: estimates,
    totals: {
      groupCount: input.groups.length,
      usableSampleCount: coveredCount,
      totalMarketValueTwd: total,
      coveredMarketValueTwd: covered,
      uncoveredMarketValueTwd: uncovered,
      coveredRatio: total > 0 ? covered / total : null,
      estimatedPnlTwd: coveredCount > 0 ? estimatedSum : null,
    },
    gaps,
    limitations: [
      "靜態情境：市值以輸入當下 TWD 計，不隨時間或價格變動",
      "未含資金流（入金、出金、配息）與手續費、稅",
      "匯率未建模：衝擊假設直接作用於已換算 TWD 市值，不分離原幣與匯率變動",
      "本輸出為假設情境，不預測價格、不構成交易建議",
    ],
  };
}
