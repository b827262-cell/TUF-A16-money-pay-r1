"use client";

// V22 情境客戶端：GET /api/portfolio（唯讀）、V21 曝險與 V22 情境純函式。
// 衝擊輸入與維度選擇只在記憶體，重新整理即重設；無任何交易控制。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  computeExposure,
  type ExposureBucket,
} from "@/lib/portfolio-exposure";
import { estimateScenarioImpact, type ScenarioGroup } from "@/lib/portfolio-scenario";
import type { PositionRecord } from "@/lib/portfolio";
import { Table } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

type Phase =
  | { kind: "loading" }
  | { kind: "ok"; data: PortfolioPayload }
  | { kind: "error"; code: number | null; message: string };

type RiskValue = {
  status?: string;
  reason?: string;
  gaps?: string[];
  limitations?: string[];
  asOf?: string | null;
  dataAsOf?: string | null;
  totals?: { originalPositionCount?: number; computableSampleCount?: number; totalMarketValueTwd?: number };
  concentration?: { hhi?: number; effectiveHoldings?: number | null; maxSingleHoldingPct?: number };
  snapshotDrawdown?: { peakDate?: string; troughDate?: string; drawdownPct?: number; observations?: number; computableObservations?: number; caveat?: string } | null;
};

type RiskPhase =
  | { kind: "loading" }
  | { kind: "ok"; value: RiskValue }
  | { kind: "error"; message: string };

type PortfolioPayload = {
  positions?: PositionRecord[];
  asOfDate?: string | null;
  dataAsOf?: string | null;
  error?: string;
};

const DIMENSIONS = [
  { id: "assetCategory", label: "資產類型", pick: (r: ReturnType<typeof computeExposure>) => r.byAssetCategory },
  { id: "investRegion", label: "投資地區", pick: (r: ReturnType<typeof computeExposure>) => r.byRegion },
  { id: "currency", label: "計價幣別", pick: (r: ReturnType<typeof computeExposure>) => r.byCurrency },
] as const;

const fmtTwd = (value: number) => value.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
const fmtPct = (value: number | null) => (value === null ? "無法計算" : `${Number(value.toFixed(2))}%`);

export function ScenarioClient() {
  const [asOfInput, setAsOfInput] = useState("");
  const [query, setQuery] = useState<{ asOf: string } | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [risk, setRisk] = useState<RiskPhase>({ kind: "loading" });
  const [dimensionId, setDimensionId] = useState<(typeof DIMENSIONS)[number]["id"]>("assetCategory");
  const [impactInputs, setImpactInputs] = useState<Record<string, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    const url = query?.asOf ? `/api/portfolio?asOf=${encodeURIComponent(query.asOf)}` : "/api/portfolio";
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (response.status === 401) {
          return { kind: "error" as const, code: 401, message: "未登入或沒有讀取權限（401）。請先完成平台登入。" };
        }
        const body = (await response.json().catch(() => null)) as PortfolioPayload | null;
        if (!response.ok) {
          return { kind: "error" as const, code: response.status, message: body?.error ?? `資料讀取失敗（${response.status}）` };
        }
        return { kind: "ok" as const, data: body ?? {} };
      })
      .then(setPhase)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setPhase({ kind: "error", code: null, message: error instanceof Error ? error.message : "連線失敗" });
      });
    // 同一 asOf 另發唯讀 MCP tools/call；失敗只影響歷史區，不阻斷情境試算。
    fetch("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "risk-1",
        method: "tools/call",
        params: { name: "get_portfolio_risk", arguments: query?.asOf ? { asOf: query.asOf } : {} },
      }),
    })
      .then(async (response) => {
        if (response.status === 401) return { kind: "error" as const, message: "歷史風險未登入（401），情境不受影響" };
        const rpc = (await response.json().catch(() => null)) as {
          error?: { message?: string };
          result?: { isError?: boolean; content?: { type: string; text: string }[] };
        } | null;
        if (!response.ok) return { kind: "error" as const, message: `MCP 請求失敗（${response.status}）` };
        if (rpc?.error?.message) return { kind: "error" as const, message: rpc.error.message };
        const text = rpc?.result?.content?.find((part) => part.type === "text")?.text;
        const value = text ? (JSON.parse(text) as RiskValue) : null;
        if (!value) return { kind: "error" as const, message: "MCP 回傳格式無法解析" };
        return { kind: "ok" as const, value };
      })
      .then(setRisk)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setRisk({ kind: "error", message: error instanceof Error ? error.message : "歷史風險連線失敗" });
      });
    return () => controller.abort();
  }, [query]);

  const data = phase.kind === "ok" ? phase.data : null;
  const positions = useMemo(() => data?.positions ?? [], [data]);
  const exposure = useMemo(() => computeExposure(positions), [positions]);
  const dimension = DIMENSIONS.find((entry) => entry.id === dimensionId)!;
  const buckets: ExposureBucket[] = dimension.pick(exposure).buckets;

  const { scenario, invalidKeys } = useMemo(() => {
    const invalid = new Set<string>();
    const groups: ScenarioGroup[] = buckets.map((bucket) => {
      const raw = (impactInputs[`${dimension.id}|${bucket.key}`] ?? "").trim();
      if (raw === "") return { key: bucket.key, marketValueTwd: bucket.valueTwd, impactPct: null };
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < -100) {
        invalid.add(bucket.key);
        return { key: bucket.key, marketValueTwd: bucket.valueTwd, impactPct: null };
      }
      return { key: bucket.key, marketValueTwd: bucket.valueTwd, impactPct: parsed };
    });
    return { scenario: estimateScenarioImpact({ dimension: dimension.label, groups }), invalidKeys: invalid };
  }, [buckets, dimension.id, dimension.label, impactInputs]);

  const totals = scenario.totals;
  const handleDate = useCallback((value: string) => {
    setPhase({ kind: "loading" });
    setRisk({ kind: "loading" });
    setQuery(value.trim() ? { asOf: value.trim() } : { asOf: "" });
  }, []);

  if (phase.kind === "loading") {
    return <section className="paper-card" aria-busy="true">載入已匯入持倉…</section>;
  }
  if (phase.kind === "error") {
    return (
      <section className="paper-card" style={{ borderColor: "#e4ac9d", background: "#fff2ec" }}>
        <strong>無法載入持倉</strong>
        <p style={{ margin: "8px 0 0" }}>{phase.message}</p>
      </section>
    );
  }
  if (exposure.totalTwd <= 0 && positions.length === 0) {
    return (
      <section className="paper-card">
        <strong>目前沒有可分析持倉</strong>
        <p style={{ margin: "8px 0 0", color: "#586a75" }}>匯入投資組合資料後，這裡會顯示曝險分組與情境試算。</p>
      </section>
    );
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="paper-card">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            handleDate(asOfInput);
          }}
          style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}
        >
          <label htmlFor="scenario-asof" style={{ fontSize: "0.9rem", color: "#425765" }}>統計日期（asOf）</label>
          <Input id="scenario-asof" type="date" value={asOfInput} onChange={(event) => setAsOfInput(event.target.value)} style={{ width: 190 }} />
          <Button type="submit" variant="outline" size="sm">查詢</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => { setAsOfInput(""); handleDate(""); }}>最新</Button>
        </form>
        <p style={{ margin: "10px 0 0", fontSize: "0.85rem", color: "#536673" }}>
          查詢日 {phase.data.asOfDate ?? "最新"}｜資料截至（dataAsOf，最新來源日）{phase.data.dataAsOf ?? "未知"}。
          各持倉估值日可能不同，本頁不是同日快照。
        </p>
      </section>

      <section className="paper-card">
        <h2 style={{ marginTop: 0, fontSize: "1.2rem" }}>歷史風險（唯讀 MCP：get_portfolio_risk）</h2>
        {risk.kind === "loading" && <p style={{ margin: 0, color: "#586a75" }}>載入歷史風險指標…</p>}
        {risk.kind === "error" && (
          <p style={{ margin: 0, color: "#8a5a16" }}>歷史風險無法載入：{risk.message}。此失敗不影響下方曝險與情境試算。</p>
        )}
        {risk.kind === "ok" && risk.value.status !== "ok" && (
          <p style={{ margin: 0, color: "#8a5a16" }}>歷史風險暫不可用：{risk.value.reason ?? "沒有可計算的資料"}。情境試算仍可進行。</p>
        )}
        {risk.kind === "ok" && risk.value.status === "ok" && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, margin: "10px 0" }}>
              <div><small style={{ color: "#586a75" }}>集中度 HHI</small><br /><strong>{typeof risk.value.concentration?.hhi === "number" ? Number(risk.value.concentration.hhi.toFixed(4)) : "無法計算"}</strong></div>
              <div><small style={{ color: "#586a75" }}>有效持股數</small><br /><strong>{risk.value.concentration?.effectiveHoldings != null ? Number(risk.value.concentration.effectiveHoldings.toFixed(2)) : "無法計算"}</strong></div>
              <div><small style={{ color: "#586a75" }}>最大單一持倉</small><br /><strong>{typeof risk.value.concentration?.maxSingleHoldingPct === "number" ? fmtPct(risk.value.concentration.maxSingleHoldingPct) : "無法計算"}</strong></div>
              <div><small style={{ color: "#586a75" }}>可計算樣本</small><br /><strong>{risk.value.totals?.computableSampleCount ?? "—"}／{risk.value.totals?.originalPositionCount ?? "—"} 筆</strong></div>
            </div>
            {risk.value.snapshotDrawdown ? (
              <p style={{ margin: "6px 0", fontSize: "0.92rem" }}>
                快照回撤：高峰 {risk.value.snapshotDrawdown.peakDate} → 低谷 {risk.value.snapshotDrawdown.troughDate}，
                <strong style={{ color: "#ad4139" }}>{typeof risk.value.snapshotDrawdown.drawdownPct === "number" ? `−${fmtPct(risk.value.snapshotDrawdown.drawdownPct)}` : `無法計算（回撤值缺失）`}</strong>
                （觀察 {risk.value.snapshotDrawdown.observations} 個、可計算 {risk.value.snapshotDrawdown.computableObservations} 個）。
                {risk.value.snapshotDrawdown.caveat && <span style={{ color: "#8a5a16" }}> {risk.value.snapshotDrawdown.caveat}</span>}
              </p>
            ) : (
              <p style={{ margin: "6px 0", fontSize: "0.92rem", color: "#8a5a16" }}>快照回撤目前不可計算；缺歷史資料不阻斷情境試算。</p>
            )}
            {(risk.value.gaps?.length ?? 0) > 0 && (
              <ul style={{ fontSize: "0.85rem", color: "#8a5a16", paddingLeft: 20, margin: "6px 0" }}>
                {risk.value.gaps!.map((gap) => <li key={gap}>{gap}</li>)}
              </ul>
            )}
            {(risk.value.limitations?.length ?? 0) > 0 && (
              <ul style={{ fontSize: "0.85rem", color: "#586a75", paddingLeft: 20, margin: "6px 0 0" }}>
                {risk.value.limitations!.map((note) => <li key={note}>{note}</li>)}
              </ul>
            )}
          </>
        )}
      </section>

      <section className="paper-card">
        <h2 style={{ marginTop: 0, fontSize: "1.2rem" }}>曝險彙總（T＝已匯入市值 {fmtTwd(exposure.totalTwd)} TWD）</h2>
        <p style={{ fontSize: "0.85rem", color: "#586a75" }}>
          可計算 {exposure.includedCount} 筆；排除（非有限非負市值）{exposure.excludedCount} 筆。計價幣別僅為計價單位，不代表匯率曝險。
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16, marginTop: 12 }}>
          {DIMENSIONS.map((entry) => {
            const breakdown = entry.pick(exposure);
            return (
              <div key={entry.id}>
                <h3 style={{ fontSize: "1rem", margin: "0 0 6px" }}>{entry.label}</h3>
                <Table>
                  <thead>
                    <tr><th style={{ textAlign: "left" }}>分組</th><th>市值 TWD</th><th>佔比</th><th>筆數</th></tr>
                  </thead>
                  <tbody>
                    {breakdown.buckets.map((bucket) => (
                      <tr key={bucket.key}>
                        <th style={{ textAlign: "left", fontWeight: 600 }}>{bucket.label}</th>
                        <td style={{ textAlign: "right" }}>{fmtTwd(bucket.valueTwd)}</td>
                        <td style={{ textAlign: "right" }}>{fmtPct(bucket.sharePct)}</td>
                        <td style={{ textAlign: "right" }}>{bucket.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            );
          })}
        </div>
        <p style={{ fontSize: "0.85rem", color: "#586a75", marginTop: 10 }}>
          ETF 穿透：{exposure.lookThrough.status === "unavailable"
            ? `未套用（${exposure.lookThrough.reason ?? "本頁沒有成分來源"}）`
            : `部分可用，覆蓋 ${fmtPct(exposure.lookThrough.coveragePct)}，未知 ${fmtTwd(exposure.lookThrough.unknownTwd)} TWD，權重未重正規化`}。
        </p>
      </section>

      <section className="paper-card">
        <h2 style={{ marginTop: 0, fontSize: "1.2rem" }}>情境衝擊試算（假設值，非預測）</h2>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
          <label htmlFor="scenario-dimension" style={{ fontSize: "0.9rem" }}>分類維度</label>
          <select
            id="scenario-dimension"
            value={dimensionId}
            onChange={(event) => setDimensionId(event.target.value as typeof dimensionId)}
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
          >
            {DIMENSIONS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
          <span style={{ fontSize: "0.85rem", color: "#586a75" }}>衝擊為 −100%～有限正值；留空＝未設定，不視為 0。輸入與維度只在記憶體，重新整理重設。</span>
        </div>
        <Table>
          <thead>
            <tr><th style={{ textAlign: "left" }}>分組</th><th>市值 TWD</th><th>衝擊 %</th><th>估計損益 TWD</th></tr>
          </thead>
          <tbody>
            {scenario.groups.map((group) => (
              <tr key={group.key}>
                <th style={{ textAlign: "left", fontWeight: 600 }}>
                  {buckets.find((bucket) => bucket.key === group.key)?.label ?? group.key}
                </th>
                <td style={{ textAlign: "right" }}>{fmtTwd(group.marketValueTwd)}</td>
                <td style={{ width: 130 }}>
                  <Input
                    aria-label={`${buckets.find((bucket) => bucket.key === group.key)?.label ?? group.key} 衝擊百分比`}
                    inputMode="decimal"
                    placeholder="未設定"
                    value={impactInputs[`${dimension.id}|${group.key}`] ?? ""}
                    onChange={(event) => setImpactInputs((prev) => ({ ...prev, [`${dimension.id}|${group.key}`]: event.target.value }))}
                    style={{ height: 30, textAlign: "right" }}
                  />
                </td>
                <td style={{ textAlign: "right", color: group.estimatedPnlTwd === null ? "#8a5a16" : undefined }}>
                  {invalidKeys.has(group.key)
                    ? "輸入無效（需 −100% 以上有限數），未採用"
                    : group.estimatedPnlTwd === null ? "未設定" : fmtTwd(group.estimatedPnlTwd)}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
        <p style={{ fontSize: "0.9rem", marginTop: 10 }}>
          估計損益：<strong>{totals.estimatedPnlTwd === null ? "未設定任何衝擊，無法估計" : `${fmtTwd(totals.estimatedPnlTwd)} TWD`}</strong>
          ｜已覆蓋 {fmtTwd(totals.coveredMarketValueTwd)} TWD（{fmtPct(totals.coveredRatio === null ? null : totals.coveredRatio * 100)}）
          ｜缺口 {fmtTwd(totals.uncoveredMarketValueTwd)} TWD
          ｜可用樣本 {totals.usableSampleCount}/{totals.groupCount} 組。
        </p>
        {scenario.gaps.length > 0 && (
          <ul style={{ fontSize: "0.85rem", color: "#8a5a16", paddingLeft: 20, margin: "8px 0" }}>
            {scenario.gaps.map((gap) => <li key={gap}>{gap}</li>)}
          </ul>
        )}
        <ul style={{ fontSize: "0.85rem", color: "#586a75", paddingLeft: 20, margin: "8px 0 0" }}>
          {scenario.limitations.map((note) => <li key={note}>{note}</li>)}
        </ul>
      </section>
    </div>
  );
}
