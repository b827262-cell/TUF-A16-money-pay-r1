// V21：投組曝險純函式。只做算術與彙總，不讀 DB／R2、不寫入、不呼叫 API。
import type { PositionRecord } from "./portfolio";
import { CLASSIFICATION_LABELS } from "./position-classification";

export const EXPOSURE_EPSILON = 1e-9;
/** 無分類／無幣別時使用的固定鍵，不併入任何具名分類。 */
export const UNCLASSIFIED = "unclassified";
/** 計價幣別只是計價單位；本模組不將其換算成任何匯率曝險。 */
export const CURRENCY_BASIS_NOTE = "計價幣別僅為計價單位，不代表匯率曝險";

export type ExposureDimension = "assetCategory" | "investRegion" | "currency";

export type ExposureBucket = {
  key: string;
  label: string;
  valueTwd: number;
  sharePct: number | null;
  count: number;
};

export type ExposureBreakdown = {
  dimension: ExposureDimension;
  totalTwd: number;
  unknownTwd: number;
  includedCount: number;
  excludedCount: number;
  buckets: ExposureBucket[];
};

export type CurrencyBreakdown = ExposureBreakdown & {
  basis: "denomination";
  fxExposure: false;
  note: string;
};

/** 呼叫端把 get_etf_exposure 的輸出整理成此形狀；一組代表同一生效日的一份成分。 */
export type EtfConstituentRow = {
  constituent_code: string;
  weight_pct: number;
  constituent_name?: string | null;
  source?: string | null;
  source_version?: string | null;
};

export type EtfConstituentSet = {
  code: string;
  effectiveDate: string;
  rows: readonly EtfConstituentRow[];
};

export type EtfExposureGroup = {
  code: string;
  valueTwd: number;
  holdingCount: number;
  status: "ok" | "partial" | "unavailable";
  effectiveDate: string | null;
  valuationDate: string | null;
  asOfMatch: boolean | null;
  coveragePct: number | null;
  coveredTwd: number;
  unknownTwd: number;
  constituentCount: number;
  reason?: string;
};

export type LookThroughSlice = { constituentCode: string; valueTwd: number; etfCount: number };

export type LookThroughReport = {
  status: "ok" | "partial" | "unavailable";
  reason?: string;
  etfCount: number;
  trustedCount: number;
  untrustedCount: number;
  etfValueTwd: number;
  coveredTwd: number;
  unknownTwd: number;
  coveragePct: number | null;
  weightsRenormalized: false;
  groups: EtfExposureGroup[];
  slices: LookThroughSlice[];
};

export type ExposureReport = {
  totalTwd: number;
  includedCount: number;
  excludedCount: number;
  byAssetCategory: ExposureBreakdown;
  byRegion: ExposureBreakdown;
  byCurrency: CurrencyBreakdown;
  lookThrough: LookThroughReport;
};

const isUsableValue = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const own = (table: object, key: string): boolean => Object.hasOwn(table, key);

const categoryLabel = (key: string): string =>
  key === UNCLASSIFIED ? "未分類" : own(CLASSIFICATION_LABELS.assetCategory, key) ? (CLASSIFICATION_LABELS.assetCategory as Record<string, string>)[key] : key;

const regionLabel = (key: string): string =>
  key === UNCLASSIFIED ? "未分類" : own(CLASSIFICATION_LABELS.investRegion, key) ? (CLASSIFICATION_LABELS.investRegion as Record<string, string>)[key] : key;

const currencyLabel = (key: string): string => (key === UNCLASSIFIED ? "未標示幣別" : key);

type BucketSeed = { key: string; label: string; value: number; count: number };

function toBuckets(seed: Map<string, BucketSeed>, total: number): ExposureBucket[] {
  return [...seed.values()]
    .map((entry) => ({
      key: entry.key,
      label: entry.label,
      valueTwd: entry.value,
      // 零分母時不給 0，也不給 NaN：比率無意義就回 null。
      sharePct: total > 0 ? (entry.value / total) * 100 : null,
      count: entry.count,
    }))
    .sort((a, b) => b.valueTwd - a.valueTwd || a.key.localeCompare(b.key));
}

function addTo(seed: Map<string, BucketSeed>, key: string, label: string, value: number) {
  const existing = seed.get(key);
  if (existing) {
    existing.value += value;
    existing.count += 1;
    return;
  }
  seed.set(key, { key, label, value, count: 1 });
}

const isEtf = (position: PositionRecord): boolean =>
  typeof position.assetCategory === "string" && position.assetCategory.startsWith("etf_");

const etfCode = (position: PositionRecord): string =>
  typeof position.assetCode === "string" ? position.assetCode.trim().toUpperCase() : "";

type ParsedConstituent = { code: string; weightPct: number; sourceKey: string };

function parseConstituents(rows: readonly EtfConstituentRow[]): { parsed: ParsedConstituent[]; reason?: string } {
  const parsed: ParsedConstituent[] = [];
  const seen = new Set<string>();
  const sourceKeys = new Set<string>();
  for (const row of rows) {
    if (!isText(row.constituent_code)) return { parsed: [], reason: "成分缺少代碼" };
    if (!isUsableValue(row.weight_pct) || row.weight_pct > 100) return { parsed: [], reason: "成分權重不是 0～100 的有限數" };
    if (!isText(row.source)) return { parsed: [], reason: "成分缺少來源，無法判定可信" };
    const code = row.constituent_code.trim();
    if (seen.has(code)) return { parsed: [], reason: `成分 ${code} 重複，無法判定版本權威` };
    seen.add(code);
    sourceKeys.add(`${row.source.trim()}|${isText(row.source_version) ? row.source_version.trim() : "-"}`);
    parsed.push({ code, weightPct: row.weight_pct, sourceKey: `${row.source.trim()}|${isText(row.source_version) ? row.source_version.trim() : "-"}` });
  }
  if (sourceKeys.size > 1) return { parsed: [], reason: `同一生效日存在多個來源／版本（${[...sourceKeys].sort().join("、")}）` };
  const coverage = parsed.reduce((sum, item) => sum + item.weightPct, 0);
  if (coverage > 100 + EXPOSURE_EPSILON) {
    return { parsed: [], reason: `權重合計 ${coverage}% 超過 100%，不重正規化` };
  }
  return { parsed };
}

/** 同一代碼、同一生效日的所有來源必須合起來看：來源不同即不可信，不得各取一份。 */
function rowsFor(code: string, effectiveDate: string, sets: readonly EtfConstituentSet[]): EtfConstituentRow[] {
  return sets
    .filter((set) => set.code.trim().toUpperCase() === code && set.effectiveDate === effectiveDate)
    .flatMap((set) => [...set.rows]);
}

export type EtfLookThroughPlan = {
  code: string;
  valueTwd: number;
  holdingCount: number;
  earliestValuationDate: string | null;
  /** 該檔 ETF 應查詢的成分截止日：min(較早已知估值日, asOf)；null 代表不設限。 */
  cutoff: string | null;
};

/**
 * 每檔 ETF 的查詢計畫。UI 與模型共用同一份規則，避免各自複製截止日判斷。
 * 同代碼多筆持有先合併，估值日取最早已知者。
 */
export function planEtfLookThrough(
  positions: readonly PositionRecord[],
  asOf: string | null = null,
): EtfLookThroughPlan[] {
  const bound = isText(asOf) ? asOf : null;
  const groups = new Map<string, { value: number; count: number; earliest: string | null }>();

  for (const position of positions) {
    if (!isEtf(position) || !isUsableValue(position.marketValueTwd)) continue;
    const code = etfCode(position);
    const valuationDate = isText(position.valuationDate) ? position.valuationDate : null;
    const group = groups.get(code);
    if (group) {
      group.value += position.marketValueTwd;
      group.count += 1;
      if (valuationDate && (!group.earliest || valuationDate < group.earliest)) group.earliest = valuationDate;
    } else {
      groups.set(code, { value: position.marketValueTwd, count: 1, earliest: valuationDate });
    }
  }

  return [...groups.entries()]
    .sort((a, b) => b[1].value - a[1].value || a[0].localeCompare(b[0]))
    .map(([code, group]) => ({
      code,
      valueTwd: group.value,
      holdingCount: group.count,
      earliestValuationDate: group.earliest,
      cutoff: [group.earliest, bound].filter(isText).sort()[0] ?? null,
    }));
}

/** 同代碼 ETF 先合併市值，再乘上同一生效日的原始權重；未知比重保留，不重正規化。 */
function lookThroughEtf(
  code: string,
  valueTwd: number,
  holdingCount: number,
  valuationDate: string | null,
  cutoff: string | null,
  sets: readonly EtfConstituentSet[],
): EtfExposureGroup {
  // cutoff 已由 planEtfLookThrough 算成「較早已知估值日」與查詢截止的較小值。
  const candidates = sets
    .filter((set) => set.code.trim().toUpperCase() === code && isText(set.effectiveDate))
    .filter((set) => !cutoff || set.effectiveDate <= cutoff)
    .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
  const base = { code, valueTwd, holdingCount, valuationDate };

  if (candidates.length === 0) {
    return {
      ...base,
      status: "unavailable",
      effectiveDate: null,
      asOfMatch: null,
      coveragePct: null,
      coveredTwd: 0,
      unknownTwd: valueTwd,
      constituentCount: 0,
      reason: cutoff ? `沒有 ${cutoff} 當日或之前的成分資料` : "沒有成分資料",
    };
  }

  const chosen = candidates[0];
  const { parsed, reason } = parseConstituents(rowsFor(code, chosen.effectiveDate, sets));
  const reference = valuationDate ?? cutoff;
  const asOfMatch = reference ? chosen.effectiveDate === reference : null;
  if (reason) {
    return {
      ...base,
      status: "unavailable",
      effectiveDate: chosen.effectiveDate,
      asOfMatch,
      coveragePct: null,
      coveredTwd: 0,
      unknownTwd: valueTwd,
      constituentCount: 0,
      reason,
    };
  }

  const coveragePct = parsed.reduce((sum, item) => sum + item.weightPct, 0);
  const coveredTwd = parsed.reduce((sum, item) => sum + (valueTwd * item.weightPct) / 100, 0);
  const unknownTwd = Math.max(0, valueTwd - coveredTwd);
  return {
    ...base,
    status: unknownTwd <= EXPOSURE_EPSILON ? "ok" : "partial",
    effectiveDate: chosen.effectiveDate,
    asOfMatch,
    coveragePct,
    coveredTwd,
    unknownTwd,
    constituentCount: parsed.length,
  };
}

export type ExposureOptions = { asOf?: string | null };

/**
 * 以 TWD 市值彙總資產類型、地區與計價幣別，並對 ETF 做分層揭露。
 * 只接受有限非負市值；其餘列計入 excludedCount，不進任何分母。
 */
export function computeExposure(
  positions: readonly PositionRecord[],
  constituents: readonly EtfConstituentSet[] = [],
  options: ExposureOptions = {},
): ExposureReport {
  const asOf = isText(options.asOf) ? options.asOf : null;
  const categorySeed = new Map<string, BucketSeed>();
  const regionSeed = new Map<string, BucketSeed>();
  const currencySeed = new Map<string, BucketSeed>();

  let totalTwd = 0;
  let includedCount = 0;
  let excludedCount = 0;

  for (const position of positions) {
    if (!isUsableValue(position.marketValueTwd)) {
      excludedCount += 1;
      continue;
    }
    includedCount += 1;
    const value = position.marketValueTwd;
    totalTwd += value;

    const categoryKey = isText(position.assetCategory) && own(CLASSIFICATION_LABELS.assetCategory, position.assetCategory)
      ? position.assetCategory
      : UNCLASSIFIED;
    addTo(categorySeed, categoryKey, categoryLabel(categoryKey), value);

    const regionKey = isText(position.investRegion) && own(CLASSIFICATION_LABELS.investRegion, position.investRegion)
      ? position.investRegion
      : UNCLASSIFIED;
    addTo(regionSeed, regionKey, regionLabel(regionKey), value);

    const currencyKey = isText(position.currency) ? position.currency.trim().toUpperCase() : UNCLASSIFIED;
    addTo(currencySeed, currencyKey, currencyLabel(currencyKey), value);
  }

  const breakdown = (dimension: ExposureDimension, seed: Map<string, BucketSeed>): ExposureBreakdown => ({
    dimension,
    totalTwd,
    unknownTwd: seed.get(UNCLASSIFIED)?.value ?? 0,
    includedCount,
    excludedCount,
    buckets: toBuckets(seed, totalTwd),
  });

  const groups = planEtfLookThrough(positions, asOf).map((plan) =>
    lookThroughEtf(plan.code, plan.valueTwd, plan.holdingCount, plan.earliestValuationDate, plan.cutoff, constituents),
  );

  const slices = new Map<string, LookThroughSlice>();
  for (const group of groups) {
    if (group.status === "unavailable" || !group.effectiveDate) continue;
    const { parsed } = parseConstituents(rowsFor(group.code, group.effectiveDate, constituents));
    for (const item of parsed) {
      const existing = slices.get(item.code);
      const value = (group.valueTwd * item.weightPct) / 100;
      if (existing) {
        existing.valueTwd += value;
        existing.etfCount += 1;
      } else {
        slices.set(item.code, { constituentCode: item.code, valueTwd: value, etfCount: 1 });
      }
    }
  }

  const etfValueTwd = groups.reduce((sum, group) => sum + group.valueTwd, 0);
  const coveredTwd = groups.reduce((sum, group) => sum + group.coveredTwd, 0);
  const unknownTwd = groups.reduce((sum, group) => sum + group.unknownTwd, 0);
  const untrustedCount = groups.filter((group) => group.status === "unavailable").length;
  const trustedCount = groups.length - untrustedCount;

  let lookStatus: LookThroughReport["status"] = "unavailable";
  let lookReason: string | undefined = "沒有 ETF 持倉";
  if (groups.length > 0) {
    const allOk = groups.every((group) => group.status === "ok");
    lookStatus = allOk ? "ok" : "partial";
    lookReason = undefined;
  }

  return {
    totalTwd,
    includedCount,
    excludedCount,
    byAssetCategory: breakdown("assetCategory", categorySeed),
    byRegion: breakdown("investRegion", regionSeed),
    byCurrency: {
      ...breakdown("currency", currencySeed),
      basis: "denomination",
      fxExposure: false,
      note: CURRENCY_BASIS_NOTE,
    },
    lookThrough: {
      status: lookStatus,
      ...(lookReason ? { reason: lookReason } : {}),
      etfCount: groups.length,
      trustedCount,
      untrustedCount,
      etfValueTwd,
      coveredTwd,
      unknownTwd,
      coveragePct: etfValueTwd > 0 ? (coveredTwd / etfValueTwd) * 100 : null,
      weightsRenormalized: false,
      groups,
      slices: [...slices.values()].sort((a, b) => b.valueTwd - a.valueTwd || a.constituentCode.localeCompare(b.constituentCode)),
    },
  };
}
