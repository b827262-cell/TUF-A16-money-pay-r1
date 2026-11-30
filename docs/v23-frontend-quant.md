# V23 RC｜前端與量化交付對照（t1x，2026-11-30；複驗版）

範圍：`work/2026-11-30/v18-probe` 現行 dist。複驗新增 `/api/market/analysis`、`components/market/technicals.tsx`、`lib/market-technicals.ts`（PM 實作，t1x 僅查驗）。未改候選程式、未碰 5173／正式環境／Git。

## 複驗證據（皆親跑）

- `node --test tests/market-technicals.test.mjs`：4/4 通過（RSI/MACD 序列、三個月回撤視窗與同源衝突拒絕、期現同時點匹配、法人五日與四種行情模式）。
- `node pm-v23-browser-check.mjs`：通過（"four pages … only approved read tools … D1 unchanged"）。首次執行出現一次 `Invalid InterceptionId` 攔截競態，重跑即過，屬 harness 抖動非產品失敗。
- `node t1x-v23-rc-check.mjs`（Miniflare＋CDP，合成 fixture 擴充為 40 日 TAIEX 收盤＋期現同時點＋延遲報價）：`RC_BROWSER_OK`，writes=0、errors=0。
  - `/market` 技術卡實測：近三個月收盤最大回撤 1.24%（2026-11-13→11-27）、RSI14=26.79、MACD −14.24／訊號 16.37／柱 −30.62、視窗 2026-08-27～11-27 共 40 筆、期現價差 +150 點（TX_FRONT−TAIEX 同時點）、法人近五日淨買賣超、延遲快照模式標示正確。
  - `/risk` 市值快照回撤仍 −25%（合成 1200→900，含資金流語意）＋HHI＋情境試算；`/exposure` ETF 穿透與三維度配置正常；`/research` 比較正常。

## 逐項對照（複驗後）

| 量化項目 | 狀態 | 證據／缺口 |
|---|---|---|
| 三個月最大回撤 | **有（指數收盤）＋部分（市值）** | `/market` 技術卡：同來源同 scope 收盤序列、三個曆月視窗、衝突日期拒算；`/risk` 另有含資金流市值回撤。投資績效回撤（TWR）仍無。 |
| RSI | **有** | RSI(14) 於 `/market` 技術卡，需 >14 筆收盤否則明示資料不足。 |
| MACD | **有** | MACD(12,26,9) line/signal/histogram 同卡，需 ≥34 筆。 |
| 法人籌碼 | **有** | `/market` 現貨買賣超＋期貨 OI；技術卡加法人近五個已發布交易日淨額。 |
| 期現價差 | **有（合成模式）** | TX_FRONT−TAIEX 同交易日同 session 同 quote_time 才計算；缺配對即明示。**正式 TAIFEX 即時/延遲 feed 未接**，目前僅合成驗證。 |
| ETF 個股穿透 | **有** | `get_etf_exposure`＋`/exposure`。 |
| 企業獲利 | **缺** | 進行中（另有人負責），本輪不等待；無營收/EPS/PER 資料集。 |
| 資產配置 | **有** | `/exposure`＋首頁成本占比。 |
| 行情模式標示 | **有** | historical/close/delayed/real_time/snapshot 五態；real_time 需 `quote_delivery=real_time` 且 ≤60 秒，正式 feed 未接故實際多為 close/delayed/snapshot。 |

## 回撤三種語意（維持分清）

1. **投資績效回撤（TWR）**：無實作；imports 無存提款流水，`get_portfolio_risk` 明示不輸出報酬。
2. **指數收盤回撤**：已實作於 `/market` 技術卡（價格序列、三個月視窗）。
3. **含資金流市值回撤**：`/risk` `snapshotDrawdown`，UI 已標 caveat。

## 殘留缺口與最小修正

- **企業獲利**：待既有進行中工作；落地後比照 macro 模式新增資料集＋工具。
- **TWR 績效回撤**：需現金流流水表（schema 變更），建議維持「不提供」並於 UI 固定標示，勿以市值回撤冒充。
- **正式 feed**：期現價差與 real_time 模式僅合成驗證；正式部署前須接 TAIFEX/Cboe 供應並回歸 `market-technicals.test.mjs`。

建議 Commit 訊息：`feat(market): V23 技術分析卡複驗——三月指數回撤/RSI/MACD/期現價差/法人五日（t1x RC 文件更新）`
