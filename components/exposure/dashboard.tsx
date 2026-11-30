"use client";

import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PositionRecord } from "@/lib/portfolio";
import {
  computeExposure,
  planEtfLookThrough,
  type EtfConstituentSet,
  type EtfLookThroughPlan,
  type ExposureBreakdown,
  type ExposureReport,
} from "@/lib/portfolio-exposure";

type PortfolioResponse = {
  dataAsOf?: string | null;
  availableDates?: string[];
  positions?: PositionRecord[];
};

type EtfExposureValue = {
  status: "ok" | "partial" | "unavailable";
  code: string;
  effectiveDate?: string;
  coverageTrusted?: boolean;
  rows?: { constituent_code: string; weight_pct: number; source?: string | null; source_version?: string | null }[];
};

type View =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; report: ExposureReport; dataAsOf: string | null; etfReads: number; etfSkipped: number };

const twd = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 });
const money = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? twd.format(Math.round(value)) : "—");
const pct = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(2)}%` : "—");

const statusText = { ok: "資料完整", partial: "部分資料", unavailable: "無可信資料" } as const;
const statusVariant = { ok: "secondary", partial: "outline", unavailable: "destructive" } as const;

/** 只讀本站 MCP；不快取、不帶持倉到外部。 */
async function callTool<T>(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/mcp", {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal,
  });
  if (!response.ok) throw new Error("站內工具讀取失敗");
  const payload = await response.json();
  const text = payload?.result?.content?.[0]?.text;
  if (typeof text !== "string") throw new Error("站內工具回應格式錯誤");
  const value = JSON.parse(text) as T & { error?: string };
  if (payload?.result?.isError) throw new Error(value?.error ?? "站內工具查詢失敗");
  return value;
}

/** 每個 ETF 代碼只讀一次；不可信或非 ok／partial 一律略過，該檔維持未知。 */
async function readConstituents(plans: EtfLookThroughPlan[], signal?: AbortSignal) {
  const sets: EtfConstituentSet[] = [];
  const targets = plans.filter((plan) => plan.code.length > 0);
  let skipped = plans.length - targets.length;
  const results = await Promise.all(
    targets.map(async (plan) => {
      const args: Record<string, unknown> = { code: plan.code };
      if (plan.cutoff) args.asOf = plan.cutoff;
      try {
        return { code: plan.code, value: await callTool<EtfExposureValue>("get_etf_exposure", args, signal) };
      } catch {
        return { code: plan.code, value: null };
      }
    }),
  );
  for (const { code, value } of results) {
    if (
      !value ||
      value.coverageTrusted !== true ||
      (value.status !== "ok" && value.status !== "partial") ||
      typeof value.effectiveDate !== "string" ||
      value.effectiveDate.length === 0 ||
      !Array.isArray(value.rows)
    ) {
      skipped += 1;
      continue;
    }
    sets.push({ code, effectiveDate: value.effectiveDate, rows: value.rows ?? [] });
  }
  return { sets, skipped, reads: targets.length };
}

function Bar({ label, value, share }: { label: string; value: number; share: number | null }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="truncate">{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {money(value)}
          <span className="ml-2 text-xs">{pct(share)}</span>
        </span>
      </div>
      <Progress value={share ?? 0} aria-label={`${label} 占比`} />
    </div>
  );
}

function BreakdownCard({ title, breakdown, note }: { title: string; breakdown: ExposureBreakdown; note?: string }) {
  return (
    <section className="rounded-xl border bg-card p-4 text-card-foreground shadow-sm">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground">
          {breakdown.buckets.length} 類 · 未知 {money(breakdown.unknownTwd)}
        </span>
      </header>
      {breakdown.buckets.length === 0 ? (
        <p className="text-sm text-muted-foreground">沒有可計算的市值。</p>
      ) : (
        <div className="space-y-3">
          {breakdown.buckets.map((bucket) => (
            <Bar key={bucket.key} label={`${bucket.label}（${bucket.count}）`} value={bucket.valueTwd} share={bucket.sharePct} />
          ))}
        </div>
      )}
      {note ? <p className="mt-3 text-xs text-muted-foreground">{note}</p> : null}
    </section>
  );
}

export function ExposureDashboard() {
  const [asOf, setAsOf] = useState("");
  const [view, setView] = useState<View>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = asOf ? `?asOf=${encodeURIComponent(asOf)}` : "";

    fetch(`/api/portfolio${query}`, { cache: "no-store", signal })
      .then((response) => {
        if (!response.ok) throw new Error("無法讀取站內持倉。");
        return response.json() as Promise<PortfolioResponse>;
      })
      .then(async (data) => {
        const positions = Array.isArray(data.positions) ? data.positions : [];
        const dataAsOf = typeof data.dataAsOf === "string" && data.dataAsOf ? data.dataAsOf : null;
        const cutoff = dataAsOf ?? (asOf || null);
        // 每檔 ETF 用自己的截止日（較早已知估值日與查詢截止取小），與模型共用同一規則。
        const plans = planEtfLookThrough(positions, cutoff);
        const { sets, skipped, reads } = await readConstituents(plans, signal);
        return { positions, dataAsOf, cutoff, reads, sets, skipped };
      })
      .then((context) => {
        if (signal.aborted) return;
        setView({
          kind: "ready",
          report: computeExposure(context.positions, context.sets, { asOf: context.cutoff }),
          dataAsOf: context.dataAsOf,
          etfReads: context.reads,
          etfSkipped: context.skipped,
        });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setView({ kind: "error", message: error instanceof Error ? error.message : "讀取失敗，請重試。" });
      });

    return () => controller.abort();
  }, [asOf, reloadKey]);

  const report = view.kind === "ready" ? view.report : null;
  const look = report?.lookThrough;
  const isEmpty = report ? report.includedCount === 0 : false;
  const lookInsufficient = Boolean(look && look.etfCount > 0 && look.status !== "ok");

  const sliceRows = useMemo(() => (look ? look.slices.slice(0, 12) : []), [look]);

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="space-y-3">
        <section className="rounded-xl border bg-card p-4 text-card-foreground shadow-sm">
          <h2 className="text-sm font-semibold">統計日與樣本</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">統計日</dt>
              <dd className="tabular-nums">{view.kind === "ready" ? view.dataAsOf ?? "最新" : "—"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">可計算樣本</dt>
              <dd className="tabular-nums">{report ? report.includedCount : "—"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">排除樣本</dt>
              <dd className="tabular-nums">{report ? report.excludedCount : "—"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">ETF 讀取</dt>
              <dd className="tabular-nums">{view.kind === "ready" ? `${view.etfReads} 檔` : "—"}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">成分不可信</dt>
              <dd className="tabular-nums">{view.kind === "ready" ? `${view.etfSkipped} 檔` : "—"}</dd>
            </div>
          </dl>
          <label className="mt-4 block text-xs text-muted-foreground" htmlFor="exposure-date">
            指定統計日（留空為最新）
          </label>
          <input
            id="exposure-date"
            type="date"
            value={asOf}
            onChange={(event) => {
              setView({ kind: "loading" });
              setAsOf(event.target.value);
            }}
            className="mt-1 w-full rounded-md border bg-background px-2 py-1 text-sm"
          />
          <button
            type="button"
            onClick={() => {
              setView({ kind: "loading" });
              setReloadKey((value) => value + 1);
            }}
            className="mt-2 w-full rounded-md border px-2 py-1 text-sm hover:bg-accent"
          >
            重新讀取
          </button>
        </section>
        <section className="rounded-xl border bg-card p-4 text-sm text-card-foreground shadow-sm">
          <h2 className="text-sm font-semibold">讀取狀態</h2>
          <p className="mt-2 text-muted-foreground">
            {view.kind === "loading" && "讀取中…"}
            {view.kind === "error" && "讀取失敗"}
            {view.kind === "ready" && (isEmpty ? "空庫：沒有可計算市值" : lookInsufficient ? "穿透資料不足" : "資料完整")}
          </p>
          {view.kind === "error" ? <p className="mt-1 text-xs text-destructive">{view.message}</p> : null}
        </section>
      </aside>

      <div className="space-y-4">
        {view.kind === "loading" ? (
          <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">正在讀取持倉與 ETF 成分…</p>
        ) : null}

        {view.kind === "error" ? (
          <div className="rounded-xl border border-destructive/40 bg-card p-6">
            <h2 className="text-sm font-semibold">讀取失敗</h2>
            <p className="mt-1 text-sm text-muted-foreground">{view.message}</p>
            <p className="mt-1 text-xs text-muted-foreground">未取得持倉，因此不顯示任何曝險數字。</p>
          </div>
        ) : null}

        {view.kind === "ready" && report ? (
          isEmpty ? (
            <div className="rounded-xl border bg-card p-6">
              <h2 className="text-sm font-semibold">空庫</h2>
              <p className="mt-1 text-sm text-muted-foreground">此統計日沒有可計算的市值，占比一律顯示「—」而非 0%。</p>
              {report.excludedCount > 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">另有 {report.excludedCount} 筆市值不是有限非負數，已排除。</p>
              ) : null}
            </div>
          ) : (
            <>
              <section className="rounded-xl border bg-card p-4 text-card-foreground shadow-sm">
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">總市值</h2>
                  <span className="text-lg font-semibold tabular-nums">TWD {money(report.totalTwd)}</span>
                </header>
                <p className="mt-1 text-xs text-muted-foreground">
                  可計算 {report.includedCount} 筆、排除 {report.excludedCount} 筆；占比分母為可計算市值合計。
                </p>
              </section>

              <div className="grid gap-4 xl:grid-cols-2">
                <BreakdownCard title="資產類型" breakdown={report.byAssetCategory} />
                <BreakdownCard title="投資區域" breakdown={report.byRegion} />
              </div>

              <BreakdownCard
                title="計價幣別"
                breakdown={report.byCurrency}
                note={`${report.byCurrency.note}；此處只按計價單位分組，未做任何匯率換算。`}
              />

              <section className="rounded-xl border bg-card p-4 text-card-foreground shadow-sm">
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">ETF 已揭露與未知市值</h2>
                  <Badge variant={look ? statusVariant[look.status] : "outline"}>{look ? statusText[look.status] : "—"}</Badge>
                </header>
                {!look || look.etfCount === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">沒有 ETF 持倉，無需穿透；直接持倉照常列入上方統計。</p>
                ) : (
                  <>
                    <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                      <div className="flex justify-between gap-2 rounded-lg border px-3 py-2">
                        <dt className="text-muted-foreground">ETF 市值</dt>
                        <dd className="tabular-nums">TWD {money(look.etfValueTwd)}</dd>
                      </div>
                      <div className="flex justify-between gap-2 rounded-lg border px-3 py-2">
                        <dt className="text-muted-foreground">已揭露</dt>
                        <dd className="tabular-nums">TWD {money(look.coveredTwd)}</dd>
                      </div>
                      <div className="flex justify-between gap-2 rounded-lg border px-3 py-2">
                        <dt className="text-muted-foreground">未知</dt>
                        <dd className="tabular-nums">TWD {money(look.unknownTwd)}</dd>
                      </div>
                      <div className="flex justify-between gap-2 rounded-lg border px-3 py-2">
                        <dt className="text-muted-foreground">覆蓋率</dt>
                        <dd className="tabular-nums">{pct(look.coveragePct)}</dd>
                      </div>
                    </dl>
                    <Progress className="mt-3" value={look.coveragePct ?? 0} aria-label="ETF 成分覆蓋率" />
                    <p className="mt-2 text-xs text-muted-foreground">
                      權重未重正規化（{String(look.weightsRenormalized)}）；可信 {look.trustedCount} 檔、不可信 {look.untrustedCount} 檔。
                    </p>
                    {lookInsufficient ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        穿透資料不足：不可信或缺少同日成分的 ETF，其市值全額列為未知，仍保留在 ETF 市值內，不併入直接持倉。
                      </p>
                    ) : null}

                    <div className="mt-3 overflow-hidden rounded-lg border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>代碼</TableHead>
                            <TableHead>狀態</TableHead>
                            <TableHead>成分日</TableHead>
                            <TableHead className="text-right">覆蓋率</TableHead>
                            <TableHead className="text-right">未知</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {look.groups.map((group) => (
                            <TableRow key={group.code}>
                              <TableCell className="font-medium">
                                {group.code || "無代碼"}
                                <span className="ml-1 text-xs text-muted-foreground">{group.holdingCount} 筆</span>
                              </TableCell>
                              <TableCell>
                                <Badge variant={statusVariant[group.status]}>{statusText[group.status]}</Badge>
                                {group.reason ? <span className="ml-2 text-xs text-muted-foreground">{group.reason}</span> : null}
                              </TableCell>
                              <TableCell className="tabular-nums">
                                {group.effectiveDate ?? "—"}
                                {group.asOfMatch === false ? <span className="ml-1 text-xs text-muted-foreground">非同日</span> : null}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">{pct(group.coveragePct)}</TableCell>
                              <TableCell className="text-right tabular-nums">{money(group.unknownTwd)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>

                    {sliceRows.length > 0 ? (
                      <div className="mt-3 overflow-hidden rounded-lg border">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>已揭露成分</TableHead>
                              <TableHead className="text-right">市值 (TWD)</TableHead>
                              <TableHead className="text-right">ETF 檔數</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {sliceRows.map((slice) => (
                              <TableRow key={slice.constituentCode}>
                                <TableCell>{slice.constituentCode}</TableCell>
                                <TableCell className="text-right tabular-nums">{money(slice.valueTwd)}</TableCell>
                                <TableCell className="text-right tabular-nums">{slice.etfCount}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            </>
          )
        ) : null}
      </div>
    </div>
  );
}
