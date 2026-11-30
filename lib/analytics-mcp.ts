// V17 P2：三個唯讀分析與總經工具。沿用 P1 的固定鍵 R2 reader 與 V16 私人授權；不做任何寫入、不外呼、不以績效猜測風險。
import { getPortfolioAsOf, parseAsOfDate, type SqlDatabase } from "./portfolio";
import { isValidIsoDate, readSnapshot, type SnapshotBucket, type SnapshotRead, type SnapshotRow } from "./market-readonly";

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const date = { type: "string", format: "date", description: "統計／觀測日期 YYYY-MM-DD" };

export const MACRO_SERIES = ["FEDFUNDS", "DEXTAUS", "CPIAUCSL", "PCEPI", "DGS2", "DGS10", "DFEDTARL", "DFEDTARU"] as const;
type MacroSeries = (typeof MACRO_SERIES)[number];

// 固定白名單：單位與口徑說明隨每列輸出；物價指數為水準，殖利率與目標區間為百分比，互不混用。
const MACRO_META: Readonly<Record<MacroSeries, { label: string; unit: string; note: string }>> = {
  FEDFUNDS: { label: "聯邦資金有效利率", unit: "percent", note: "FRED 月頻均值；observation_date 為期間首日，非發布日" },
  DEXTAUS: { label: "美元兌新台幣匯率", unit: "TWD_per_USD", note: "FRED 日頻；觀測日非發布日" },
  CPIAUCSL: { label: "美國消費者物價指數", unit: "index_1982_84=100", note: "指數水準，不是年增率；兩者不可混列" },
  PCEPI: { label: "個人消費支出物價指數", unit: "index_2017=100", note: "季調；2017=100 指數水準，不是年增率；observation_date 為期間首日，非發布日" },
  DGS2: { label: "美國 2 年期公債殖利率", unit: "percent", note: "常數到期殖利率，日頻百分比；不是債券價格或報酬率" },
  DGS10: { label: "美國 10 年期公債殖利率", unit: "percent", note: "常數到期殖利率，日頻百分比；不是債券價格或報酬率" },
  DFEDTARL: { label: "Fed 目標區間下限", unit: "percent", note: "日頻目標區間下限；與上限成對，不可相加或平均當政策利率" },
  DFEDTARU: { label: "Fed 目標區間上限", unit: "percent", note: "日頻目標區間上限；與下限成對，不可相加或平均當政策利率" },
};

export const ANALYTICS_TOOL_NAMES = [
  "get_etf_exposure",
  "get_portfolio_risk",
  "get_macro_indicators",
] as const;

export const analyticsTools = [
  {
    name: "get_etf_exposure",
    description: "查詢單一 ETF 的已驗證成分股權重：以精確代碼與成分生效日匹配，輸出已覆蓋／未知比例；缺資料不重正規化，無資料回 unavailable。",
    inputSchema: {
      type: "object",
      properties: { code: { type: "string", description: "ETF 代碼，精確匹配" }, asOf: date },
      required: ["code"],
      additionalProperties: false,
    },
    annotations: readOnly,
  },
  {
    name: "get_portfolio_risk",
    description: "以私人庫存持倉計算集中度（HHI）、最大單筆比重與可計算樣本數；快照市值序列回撤可能含資金進出，非投資報酬、波動率或 VaR。",
    inputSchema: { type: "object", properties: { asOf: date }, additionalProperties: false },
    annotations: readOnly,
  },
  {
    name: "get_macro_indicators",
    description: "查詢 Fed 資金利率與目標區間、美元兌台幣匯率、美國 CPI／PCE 物價指數、2 年與 10 年期美債殖利率的已驗證快照；保留原始 series ID、觀測日、單位與發布日（未知則明示 null），物價為指數非年增率、殖利率與目標區間為百分比。",
    inputSchema: {
      type: "object",
      properties: { from: date, to: date, indicator: { type: "string", enum: [...MACRO_SERIES] } },
      additionalProperties: false,
    },
    annotations: readOnly,
  },
];

type Outcome = { ok: true; value: unknown } | { ok: false; error: string };

const ANALYTICS_TOOL_SET: ReadonlySet<string> = new Set(ANALYTICS_TOOL_NAMES);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function dateArg(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isValidIsoDate(value)) throw new Error(`${label} 必須是 YYYY-MM-DD`);
  return value;
}

function enumArg<T extends string>(value: unknown, label: string, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value as T)) throw new Error(`${label} 僅接受 ${allowed.join("、")}`);
  return value as T;
}

function range(from: string | undefined, to: string | undefined): { from: string | null; to: string | null } {
  if (from && to && from > to) throw new Error("起始日期不可晚於結束日期");
  return { from: from ?? null, to: to ?? null };
}

const inRange = (row: SnapshotRow, from?: string, to?: string) =>
  (!from || row.trade_date >= from) && (!to || row.trade_date <= to);

const latest = (values: (string | null | undefined)[]): string | null =>
  values.filter((value): value is string => typeof value === "string").sort().at(-1) ?? null;

function envelope(tool: string, read: SnapshotRead, filters: Record<string, unknown>, unit: string, extra: Record<string, unknown>, asOfOverride?: string, statusOverride?: string) {
  const rows = (extra.rows ?? []) as Record<string, unknown>[];
  const missing = (extra.missing ?? []) as string[];
  const skipped = (extra.skipped ?? 0) as number;
  return {
    status: statusOverride ?? (missing.length > 0 ? "partial" : "ok"),
    tool,
    asOf: asOfOverride ?? (latest(rows.map((row) => String(row.trade_date ?? ""))) || null),
    fetchedAt: read.status === "ok" ? latest(read.rows.map((row) => row.fetched_at)) : null,
    unit,
    timeZone: "Asia/Taipei",
    filters,
    count: rows.length,
    skipped,
    missing,
    ...extra,
  };
}

function unavailable(tool: string, reason: string, filters: Record<string, unknown>, unit: string) {
  return { status: "unavailable", tool, reason, asOf: null, fetchedAt: null, unit, timeZone: "Asia/Taipei", filters, count: 0, skipped: 0, missing: [], rows: [] };
}

// ---------- get_etf_exposure ----------

type Constituent = { code: string; constituentCode: string; constituentName: string | null; weightPct: number; row: SnapshotRow };

function toConstituent(row: SnapshotRow): Constituent | null {
  // P2 契約：code 精確代碼、weight_pct 為有限非負百分比；不合格列不採用（呼叫端計 skipped）。
  if (!isText(row.code) || !isText(row.constituent_code)) return null;
  if (!isNumber(row.weight_pct) || row.weight_pct < 0) return null;
  if (row.constituent_name !== undefined && row.constituent_name !== null && !isText(row.constituent_name)) return null;
  return {
    code: row.code.trim().toUpperCase(),
    constituentCode: row.constituent_code.trim(),
    constituentName: typeof row.constituent_name === "string" ? row.constituent_name.trim() : null,
    weightPct: row.weight_pct,
    row,
  };
}

async function etfExposure(args: Record<string, unknown>, bucket?: SnapshotBucket) {
  if (!isText(args.code)) throw new Error("code 必填，須為非空字串");
  const code = args.code.trim().toUpperCase();
  const asOf = args.asOf === undefined ? undefined : dateArg(args.asOf, "asOf");
  const filters = { code, asOf: asOf ?? null };

  const read = await readSnapshot(bucket, "v17/etf_constituents.json");
  if (read.status !== "ok") return unavailable("get_etf_exposure", read.reason, filters, "percent");

  let skipped = 0;
  const all: Constituent[] = [];
  for (const row of read.rows) {
    const parsed = toConstituent(row);
    if (parsed) all.push(parsed);
    else skipped += 1;
  }

  const matched = all.filter((item) => item.code === code);
  // 選定時點：只取生效日 <= asOf 的成分；asOf 未提供時以快照最新生效日為基準，絕不取未來成分。
  const cutoff = asOf ?? latest(matched.map((item) => item.row.trade_date));
  if (!cutoff) return unavailable("get_etf_exposure", "沒有此代碼的已驗證成分資料", filters, "percent");
  const usable = matched.filter((item) => item.row.trade_date <= cutoff);
  if (usable.length === 0) return unavailable("get_etf_exposure", "沒有符合時點的已驗證成分資料", filters, "percent");

  const effectiveDate = latest(usable.map((item) => item.row.trade_date))!;
  // 只採用當期生效日的成分；同一成分重複時保留最後一列並標記覆蓋率不可信。
  const chosen = new Map<string, Constituent>();
  const sourceKeys = new Set<string>();
  let duplicateCodes = 0;
  for (const item of usable) {
    if (item.row.trade_date !== effectiveDate) continue;
    sourceKeys.add(`${item.row.source}|${isText(item.row.source_version) ? item.row.source_version : "-"}`);
    if (chosen.has(item.constituentCode)) duplicateCodes += 1;
    chosen.set(item.constituentCode, item);
  }
  // 同一生效日來源或版本互斥：不得合併成一份清單，直接拒絕，不宣稱任何覆蓋。
  if (sourceKeys.size > 1) {
    return unavailable("get_etf_exposure", `生效日 ${effectiveDate} 存在多個來源／版本（${[...sourceKeys].sort().join("、")}），互斥成分不得合併成一份`, filters, "percent");
  }

  const rows = [...chosen.values()]
    .map((item) => ({
      constituent_code: item.constituentCode,
      constituent_name: item.constituentName,
      weight_pct: item.weightPct,
      effective_date: effectiveDate,
      source: item.row.source,
      source_url: item.row.source_url ?? null,
      source_version: item.row.source_version ?? null,
      fetched_at: item.row.fetched_at ?? null,
    }))
    .sort((a, b) => b.weight_pct - a.weight_pct);

  // 守恆：輸出原始權重，缺資料不重正規化；覆蓋率＝權重總和，未知＝100−覆蓋（可為負時明示異常）。
  const coveragePct = rows.reduce((sum, row) => sum + row.weight_pct, 0);
  const unknownPct = 100 - coveragePct;
  const gaps: string[] = [];
  let coverageTrusted = true;
  if (unknownPct < -1e-9) {
    gaps.push(`權重合計 ${coveragePct}% 超過 100%，原始權重原樣輸出，請查核來源`);
    coverageTrusted = false;
  }
  if (duplicateCodes > 0) {
    gaps.push(`${duplicateCodes} 筆生效日 ${effectiveDate} 的成分在同一來源下重複且無法分辨版本權威，不宣稱可信覆蓋`);
    coverageTrusted = false;
  }
  const missing: string[] = [];
  const status = Math.abs(unknownPct) <= 1e-9 && coverageTrusted ? "ok" : "partial";
  return envelope("get_etf_exposure", read, filters, "percent", {
    rows,
    missing,
    skipped,
    code,
    effectiveDate,
    coveragePct,
    unknownPct,
    coverageTrusted,
    weightsRenormalized: false,
    constituentCount: rows.length,
    gaps,
  }, effectiveDate, status);
}

// ---------- get_portfolio_risk ----------

// 回撤語意：高峰必須在低谷之前；出現正高峰之前的零值無法作分母，一律略過；
// 高峰之後的零值是真正回撤（100%），保留。回報實際可計算筆數。
function maxDrawdown(rows: { date: string; value: number }[]) {
  let peak: { date: string; value: number } | undefined;
  let result: { drawdownPct: number; peakDate: string; troughDate: string } | null = null;
  let computable = 0;
  for (const row of rows) {
    if (!peak && row.value <= 0) continue;
    computable += 1;
    if (!peak || row.value > peak.value) peak = row;
    const drawdown = ((peak.value - row.value) / peak.value) * 100;
    if (!result || drawdown > result.drawdownPct) result = { drawdownPct: drawdown, peakDate: peak.date, troughDate: row.date };
  }
  return { result, computable };
}

type SnapshotPoint = { snapshotDate: string; marketValueTwd: number };

async function listPortfolioSnapshots(db: SqlDatabase, asOf: string | null): Promise<SnapshotPoint[]> {
  // 使用者指定 asOf 即為回撤序列的截止日：絕不讀取截止日之後的快照低谷。
  const sql = `SELECT snapshot_date AS snapshotDate, market_value_twd AS marketValueTwd FROM portfolio_snapshots${asOf ? " WHERE snapshot_date <= ?" : ""} ORDER BY snapshot_date`;
  const result = await db.prepare(sql).bind(...(asOf ? [asOf] : [])).all<SnapshotPoint>();
  return (result.results ?? []).filter((row) => isValidIsoDate(row.snapshotDate) && isNumber(row.marketValueTwd) && row.marketValueTwd >= 0);
}

async function portfolioRisk(args: Record<string, unknown>, db: SqlDatabase) {
  // 參數驗證在前，可給使用者可讀提示；之後的內部查詢例外一律轉通用訊息，不回傳原始 SQL／schema。
  const asOf = parseAsOfDate(args.asOf);
  const filters = { asOf: asOf ?? null };
  let portfolio;
  try {
    portfolio = await getPortfolioAsOf(db, asOf);
  } catch {
    throw new Error("查詢失敗");
  }

  const gaps: string[] = [];
  const valid = portfolio.positions.filter((position) => isNumber(position.marketValueTwd) && position.marketValueTwd >= 0);
  const invalidCount = portfolio.positions.length - valid.length;
  if (invalidCount > 0) gaps.push(`${invalidCount} 筆持倉市值非有限非負數，已排除於集中度分母`);
  const total = valid.reduce((sum, position) => sum + position.marketValueTwd, 0);
  if (valid.length === 0 || total <= 0) {
    return unavailable("get_portfolio_risk", "沒有可計算的持倉市值", filters, "TWD");
  }

  // 集中度合併可確認同一標的（精確代碼）的跨批持倉；無代碼者不併、另計未知覆蓋，原始筆數保留。
  const groups = new Map<string, { valueTwd: number; positionCount: number; code: string | null }>();
  for (const position of valid) {
    const code = position.assetCode && position.assetCode.trim() ? position.assetCode.trim().toUpperCase() : null;
    const key = code ?? `unidentified:${position.id}`;
    const group = groups.get(key) ?? { valueTwd: 0, positionCount: 0, code };
    group.valueTwd += position.marketValueTwd;
    group.positionCount += 1;
    groups.set(key, group);
  }

  let hhi = 0;
  let maxSinglePct = 0;
  let mergedCount = 0;
  let unidentifiedValue = 0;
  for (const group of groups.values()) {
    const weight = group.valueTwd / total;
    hhi += weight * weight;
    maxSinglePct = Math.max(maxSinglePct, weight * 100);
    mergedCount += 1;
    if (group.code === null) unidentifiedValue += group.valueTwd;
  }

  let snapshots: SnapshotPoint[];
  try {
    snapshots = await listPortfolioSnapshots(db, asOf);
  } catch {
    // 快照查詢的內部錯誤同樣不得外洩；寧可整體失敗，不可假裝「0 個快照」。
    throw new Error("查詢失敗");
  }
  let drawdown: Record<string, unknown> | null = null;
  if (snapshots.length >= 3) {
    const points = snapshots.map((row) => ({ date: row.snapshotDate, value: row.marketValueTwd }));
    const { result, computable } = maxDrawdown(points);
    if (result) {
      drawdown = {
        series: "portfolio_snapshots",
        observations: points.length,
        computableObservations: computable,
        peakDate: result.peakDate,
        troughDate: result.troughDate,
        drawdownPct: result.drawdownPct,
        unit: "percent",
        caveat: "快照市值序列可能含資金流入流出，且各快照估值日不同；不得當成投資報酬、波動率或 VaR",
      };
    } else {
      gaps.push(`快照 ${points.length} 個在 ${asOf ?? "現况"} 截止前皆無正值（正高峰出現前的零值無法作分母），不提供市值序列回撤`);
    }
  } else {
    gaps.push(`可比快照僅 ${snapshots.length} 個（需至少 3 個），不提供市值序列回撤`);
  }
  if (!portfolio.dataAsOf) gaps.push("缺少 dataAsOf，無法標示最新來源日");

  return {
    status: "ok",
    tool: "get_portfolio_risk",
    asOf: portfolio.asOfDate,
    dataAsOf: portfolio.dataAsOf,
    currency: "TWD",
    timeZone: "Asia/Taipei",
    unit: "TWD",
    filters,
    totals: { originalPositionCount: portfolio.positions.length, computableSampleCount: valid.length, totalMarketValueTwd: total },
    concentration: {
      method: "HHI",
      hhi,
      effectiveHoldings: hhi > 0 ? 1 / hhi : null,
      maxSingleHoldingPct: maxSinglePct,
      mergedHoldingCount: mergedCount,
      unidentifiedValueTwd: unidentifiedValue,
      unidentifiedPct: (unidentifiedValue / total) * 100,
    },
    snapshotDrawdown: drawdown,
    gaps,
    limitations: [
      "集中度與比重以已匯入持倉市值計算，不含未匯入資產",
      "市值序列回撤含資金進出；本工具不輸出投資報酬、波動率或 VaR",
      "未覆蓋持倉與缺來源的資訊以 gaps 明示，不以績效或猜測補值",
    ],
  };
}

// ---------- get_macro_indicators ----------

type MacroRow = { seriesId: string; value: number; unit: string | null; releaseDate: string | null; row: SnapshotRow };

function toMacroRow(row: SnapshotRow): MacroRow | null {
  if (!isText(row.series_id)) return null;
  if (!isNumber(row.value)) return null;
  if (row.unit !== undefined && row.unit !== null && !isText(row.unit)) return null;
  if (row.release_date !== undefined && row.release_date !== null && !isValidIsoDate(row.release_date)) return null;
  return {
    seriesId: row.series_id.trim().toUpperCase(),
    value: row.value,
    unit: typeof row.unit === "string" ? row.unit.trim() : null,
    releaseDate: typeof row.release_date === "string" ? row.release_date : null,
    row,
  };
}

async function macroIndicators(args: Record<string, unknown>, bucket?: SnapshotBucket) {
  const from = args.from === undefined ? undefined : dateArg(args.from, "from");
  const to = args.to === undefined ? undefined : dateArg(args.to, "to");
  const indicator = enumArg(args.indicator, "indicator", MACRO_SERIES);
  const filters = { ...range(from, to), indicator: indicator ?? null };

  const read = await readSnapshot(bucket, "v17/macro_observations.json");
  if (read.status !== "ok") return unavailable("get_macro_indicators", read.reason, filters, "mixed");

  let skipped = 0;
  let unitMismatch = 0;
  const parsed: MacroRow[] = [];
  for (const row of read.rows) {
    const macro = toMacroRow(row);
    if (!macro) { skipped += 1; continue; }
    // 白名單外的 series 一律跳過並計入 skipped，絕不外流；日期／indicator 過濾不算 skipped。
    if (!MACRO_SERIES.includes(macro.seriesId as MacroSeries)) { skipped += 1; continue; }
    // 單位須與來源語意一致：列上提供單位但與白名單定義矛盾（如把美 CPI 指數水準標成年增率）即拒收。
    const meta = MACRO_META[macro.seriesId as MacroSeries];
    if (macro.unit !== null && macro.unit !== meta.unit) { skipped += 1; unitMismatch += 1; continue; }
    parsed.push(macro);
  }

  const usable = parsed.filter((macro) => inRange(macro.row, from, to))
    .filter((macro) => !indicator || macro.seriesId === indicator)
    .sort((a, b) => String(b.row.trade_date).localeCompare(String(a.row.trade_date)) || a.seriesId.localeCompare(b.seriesId));
  if (usable.length === 0) return unavailable("get_macro_indicators", "沒有符合條件的已驗證總經資料", filters, "mixed");

  const rows = usable.map((macro) => {
    const meta = MACRO_META[macro.seriesId as MacroSeries];
    return {
      series_id: macro.seriesId,
      label: meta.label,
      trade_date: macro.row.trade_date,
      value: macro.value,
      unit: macro.unit ?? meta.unit,
      release_date: macro.releaseDate,
      release_date_note: macro.releaseDate === null ? "來源樣本無逐筆發布日，發布時間未知" : null,
      note: meta.note,
      source: macro.row.source,
      source_url: macro.row.source_url ?? null,
      source_version: macro.row.source_version ?? null,
      fetched_at: macro.row.fetched_at ?? null,
    };
  });
  const missing = indicator ? [] : MACRO_SERIES.filter((series) => !rows.some((row) => row.series_id === series));
  const gaps = unitMismatch > 0 ? [`${unitMismatch} 筆單位與 series 語意不符（例如把美 CPI 指數水準當成年增率），已拒收不採用`] : [];
  return envelope("get_macro_indicators", read, filters, "mixed", { rows, missing, skipped, gaps });
}

/** 非分析工具回 null，讓 site-mcp 續走 P1／原有路徑。 */
export async function callAnalyticsTool(name: string, args: Record<string, unknown>, db: SqlDatabase, bucket?: SnapshotBucket): Promise<Outcome | null> {
  if (!ANALYTICS_TOOL_SET.has(name)) return null;
  try {
    if (name === "get_etf_exposure") return { ok: true, value: await etfExposure(args, bucket) };
    if (name === "get_portfolio_risk") return { ok: true, value: await portfolioRisk(args, db) };
    return { ok: true, value: await macroIndicators(args, bucket) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "查詢失敗" };
  }
}
