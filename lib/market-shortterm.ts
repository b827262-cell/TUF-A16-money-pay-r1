// RC2：短期行情快取讀取（R2 `market/shortterm/<scope>/`）。
// 只讀；保留期只比較寫入端算好的 `expires_at`，不重算、不以 fetched_at 回推。
// 缺 `expires_at`、格式不合法或無法解析的物件一律視為缺口：保護、不服務。
import type { SnapshotBucket } from "./market-readonly";

export const SHORTTERM_PREFIX = "market/shortterm/";
export const SHORTTERM_SCOPES = ["market_quotes", "institutional_cash_flows", "institutional_futures"] as const;
export type ShortTermScope = (typeof SHORTTERM_SCOPES)[number];

type ListPage = { objects?: { key?: string }[]; truncated?: boolean; cursor?: string };
type ListableBucket = SnapshotBucket & {
  list?: (options: { prefix: string; cursor?: string; limit?: number }) => Promise<ListPage>;
};

export type ShortTermRead =
  | { status: "ok"; key: string; rows: Record<string, unknown>[]; expiresAt: string }
  | { status: "unavailable"; reason: string };

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 只掃最新幾個版本；更舊的版本由清理端處理，不在讀取路徑列舉整桶。 */
const MAX_CANDIDATES = 5;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** 帶時區的 UTC ISO 瞬間；缺時區、日曆不存在（如 2026-02-30）或不可解析一律回 null。 */
export function parseInstant(value: unknown): number | null {
  if (!isText(value) || !ISO_INSTANT.test(value)) return null;
  const [year, month, date] = value.slice(0, 10).split("-").map(Number);
  const round = new Date(Date.UTC(year, month - 1, date));
  if (round.getUTCFullYear() !== year || round.getUTCMonth() !== month - 1 || round.getUTCDate() !== date) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** 短期快取列仍須是已驗證觀測，否則不得進到服務層（不混入未驗證資料）。 */
const isVerifiedRow = (row: Record<string, unknown>): boolean =>
  row.verification_status === "verified" && isText(row.source) && typeof row.trade_date === "string" && ISO_DATE.test(row.trade_date);

/**
 * 取某 scope 最新的可用短期快取。
 * 逾期判定：`now > expires_at` 才算逾期（RC2 凍結政策：剛好等於仍保留）。
 */
export async function readShortTermLatest(
  bucket: SnapshotBucket | undefined,
  scope: ShortTermScope,
  now: Date,
): Promise<ShortTermRead> {
  const listable = bucket as ListableBucket | undefined;
  if (!listable || typeof listable.list !== "function") {
    return { status: "unavailable", reason: "快照來源不支援短期快取列舉" };
  }

  const prefix = `${SHORTTERM_PREFIX}${scope}/`;
  let keys: string[];
  try {
    const page = await listable.list({ prefix, limit: 1000 });
    keys = (page.objects ?? [])
      .map((object) => object?.key)
      .filter((key): key is string => isText(key) && key.startsWith(prefix))
      .sort()
      .reverse();
  } catch {
    return { status: "unavailable", reason: "列舉短期快取失敗" };
  }
  if (keys.length === 0) return { status: "unavailable", reason: "短期快取沒有物件" };

  let expired = 0;
  let gap = 0;
  for (const key of keys.slice(0, MAX_CANDIDATES)) {
    let payload: unknown;
    try {
      const object = await listable.get(key);
      if (!object) continue;
      payload = JSON.parse(await object.text());
    } catch {
      gap += 1;
      continue;
    }
    if (!isObject(payload)) {
      gap += 1;
      continue;
    }
    const expiresAt = payload.expires_at;
    const expiresMs = parseInstant(expiresAt);
    if (expiresMs === null) {
      gap += 1;
      continue;
    }
    if (now.getTime() > expiresMs) {
      expired += 1;
      continue;
    }
    const rows = Array.isArray(payload.rows) ? payload.rows.filter(isObject).filter(isVerifiedRow) : [];
    if (rows.length === 0) {
      gap += 1;
      continue;
    }
    return { status: "ok", key, rows, expiresAt: expiresAt as string };
  }

  if (expired > 0) return { status: "unavailable", reason: "短期快取已全部超過保留期" };
  return { status: "unavailable", reason: gap > 0 ? "短期快取缺 expires_at 或沒有已驗證列（受保護，不服務）" : "短期快取沒有可用列" };
}
