import type { PositionRecord } from "./portfolio";
import { parseCsv } from "./parse-csv";
import { CLASSIFICATION_LABELS } from "./position-classification";

export type Kind = "fund" | "stock" | "etf" | "security" | "other";
export type Scope = "all" | "fund" | "securities";
export const kindLabel: Record<Kind, string> = {
  fund: "基金", stock: "股票", etf: "ETF", security: "證券待細分", other: "其他資產",
};

export type Holding = {
  id: string; code: string; name: string; kind: Kind; category: string;
  source: string; date: string; currency: string; status: string; risk: string;
  value: number; cost: number | null; pricePnl: number | null; dividend: number | null;
  units: number | null; price: number | null;
};

// Older Taiwanese broker exports contain only the TWSE short name in 股票名稱.
const legacySymbols = new Map([
  ["中信中國50", "00752"], ["中信中國高股息", "00882"], ["永豐中國科技50大", "00887"],
  ["野村全球航運龍頭", "00960"], ["元大台灣50反1", "00632R"], ["統一", "1216"],
]);

function classify(type: string, category: string, code: string, name: string, source: string): Kind {
  if (/^etf_/.test(category) || /ETF/i.test(type)) return "etf";
  if (/_fund$/.test(category) || /基金|fund/i.test(type) || source === "fund_csv") return "fund";
  const security = category === "stock" || /證券|股票|個股|^台股$|stock/i.test(type) || source === "stock_csv";
  if (/\bETF\b/i.test(name) || (security && /^00\d{2,4}[A-Z]?$/.test(code))) return "etf";
  if (security) {
    if (/個股|股票|stock/i.test(type) || /^[1-9]\d{3}$/.test(code)) return "stock";
    return "security";
  }
  if (/基金|\bfund\b/i.test(name)) return "fund";
  return "other";
}

const sourceNames: Record<string, string> = {
  full_asset_csv: "全資產庫存",
  fund_csv: "基金庫存", stock_csv: "證券庫存", fund_detail_ocr: "基金明細",
  ocr_reviewed: "已校對影像", monthly_statement_video: "月結對帳單",
};

export function fromPosition(p: PositionRecord): Holding {
  const isBrokerRow = p.sourceKind === "stock_csv" || /證券/.test(p.assetType);
  const code = p.assetCode || (isBrokerRow ? legacySymbols.get(p.assetName.trim()) : "") || "";
  const kind = classify(p.assetType, p.assetCategory || "", code, p.assetName, p.sourceKind);
  const category = p.assetCategory && CLASSIFICATION_LABELS.assetCategory[p.assetCategory];
  const cost = p.costBasisTwd === 0 && p.marketValueTwd !== 0 ? null : p.costBasisTwd;
  return {
    id: String(p.id), code, name: p.assetName, kind,
    category: kind === "security" || (kind === "etf" && p.assetCategory === "stock") ? kindLabel[kind] : category || kindLabel[kind],
    source: sourceNames[p.sourceKind] || p.sourceKind, date: p.valuationDate || "", currency: p.currency,
    risk: p.riskRewardLevel || "", status: "", value: p.marketValueTwd, cost,
    pricePnl: cost === null ? null : p.marketValueTwd - cost,
    dividend: p.dividendTwd, units: p.units, price: p.marketPrice || null,
  };
}

export function readAssetCsv(text: string): Holding[] {
  const [header = [], ...lines] = parseCsv(text.replace(/^\uFEFF/, ""));
  const required = ["資產大類", "標的名稱", "參考市值(TWD)", "投資成本(TWD)"];
  const missing = required.filter(k => !header.includes(k));
  if (missing.length) throw new Error("請選擇「全資產明細」CSV，缺少欄位：" + missing.join("、"));
  if (!lines.length) throw new Error("檔案沒有持倉明細。");
  return lines.map((cells, i) => {
    const get = (key: string) => cells[header.indexOf(key)] || "";
    const number = (key: string) => {
      const str = get(key);
      if (!str || str === "—" || str === "－") return null;
      const n = Number(str.replaceAll(",", ""));
      if (!Number.isFinite(n)) throw new Error(`第 ${i + 2} 列的「${key}」需要有效數字。`);
      return n;
    };
    const name = get("標的名稱"), value = number("參考市值(TWD)");
    if (!name || value === null) throw new Error(`第 ${i + 2} 列缺少名稱或市值。`);
    const type = get("資產大類");
    const code = get("標的代碼") || (/證券/.test(type) ? legacySymbols.get(name) : "") || "";
    const kind = classify(type, "", code, name, "");
    const cost = number("投資成本(TWD)");
    return {
      id: String(i), code, name, kind, value, cost, pricePnl: cost === null ? null : value - cost,
      category: get("配置桶別") || kindLabel[kind], risk: get("風險報酬等級"),
      source: get("平台"), date: get("淨值/報價日期"), currency: get("計價幣別"),
      status: get("更新狀態"), dividend: number("累計配息(TWD)"), units: number("持有單位數/股數"),
      price: number("最新淨值/市價"),
    };
  });
}

export function inScope(p: Holding, scope: Scope): boolean {
  return scope === "all" || (scope === "fund" ? p.kind === "fund" : ["etf", "stock", "security"].includes(p.kind));
}

export function totalPnl(p: Holding): number | null {
  return p.pricePnl === null || p.dividend === null ? null : p.pricePnl + p.dividend;
}

export function sumKnown(values: (number | null)[]): number | null {
  if (values.some(value => value === null)) return null;
  return (values as number[]).reduce((total, value) => total + value, 0);
}

export function ratio(value: number | null, base: number | null): number | null {
  return value === null || base === null || base <= 0 ? null : value / base * 100;
}
