# V23 RC｜t1t Backend 與 MCP 查驗

候選：`work/2026-11-30/v18-probe`（HEAD 未動）。查驗日 2026-11-30。
本包只新增本文件；未改任何程式、未重建 dist、未部署、未對正式端點發出請求。

## 1. 方法

1. 讀 `docs/market-research.md`、`lib/site-mcp.ts`、`lib/market-mcp.ts`、`lib/analytics-mcp.ts`、`lib/market-readonly.ts`、`lib/portfolio.ts` 與各頁面取數程式。
2. 以既有隔離測試（合成 D1／R2）核對工具數、唯讀標記與回傳形狀。
3. 真實資料僅在「本終端存在已授權的正式私人 MCP 呼叫途徑」時才執行；本次不存在，原因見 §4。

## 2. 12 個工具逐項

| # | 工具 | 來源層 | 唯讀標記 | 網站重用同一來源 | 隔離測試 |
|---|---|---|---|---|---|
| 1 | `get_portfolio_summary` | D1（`getPortfolioAsOf`） | readOnlyHint | 首頁／`/analysis` 走 `/api/portfolio`，同一 `getPortfolioAsOf` | site-mcp |
| 2 | `list_holdings` | D1 | readOnlyHint | `/analysis` 持倉清單（`/api/portfolio` → `fromPosition`） | site-mcp |
| 3 | `get_asset_allocation` | D1 | readOnlyHint | `/analysis` 配置圖以同一持倉在瀏覽器彙總 | site-mcp |
| 4 | `list_snapshot_dates` | D1（`listAppliedDates`） | readOnlyHint | 首頁 `availableDates`（`/api/portfolio`） | site-mcp |
| 5 | `compare_snapshots` | D1（`comparePortfolioAsOf`） | readOnlyHint | 首頁日期比較走 `/api/comparison`，同一函式 | site-mcp |
| 6 | `get_market_indices` | R2 `v17/market_quotes.json` | readOnlyHint | `/market`、`/research` 經 `/api/market/overview` | market-mcp／market-overview |
| 7 | `get_institutional_flows` | R2 `v17/institutional_cash_flows.json` | readOnlyHint | 同上（`/market`） | market-mcp／market-overview |
| 8 | `get_futures_positions` | R2 `v17/institutional_futures.json` | readOnlyHint | 同上（`/market`） | market-mcp／market-overview |
| 9 | `get_vix_indices` | R2 `v17/market_quotes.json` | readOnlyHint | 同上（`/market`、`/research`） | market-mcp／market-overview |
| 10 | `get_etf_exposure` | R2 `v17/etf_constituents.json` | readOnlyHint | `/exposure` 直接以 `/mcp` 呼叫 | analytics-mcp／portfolio-exposure |
| 11 | `get_portfolio_risk` | D1＋R2 快照序列 | readOnlyHint | `/risk` 以 `/mcp` 呼叫 | analytics-mcp |
| 12 | `get_macro_indicators` | R2 `v17/macro_observations.json` | readOnlyHint | 目前無網站頁面（僅 MCP） | analytics-mcp |

- 原五（1–5）與新增七（6–12）合計 12；`tests/site-mcp.test.mjs:17` 與 `tests/analytics-mcp.test.mjs:118` 都斷言 `tools.length === 12` 且 `every(t => t.annotations.readOnlyHint)`。
- 唯讀在資料層也成立：市場／分析工具只經 `readSnapshot` 的 `bucket.get`（`SnapshotBucket` 型別只暴露 `get`）；投組工具只走 `getPortfolioAsOf` 等 SELECT 路徑。寫入 SQL 僅存在於 `app/api/import|ocr|snapshots`，12 個工具均不觸及。
- `get_etf_exposure` 具 `coverageTrusted`、`unknownPct`、`weightsRenormalized:false`；`get_portfolio_risk` 明示快照回撤非報酬／波動率／VaR；`get_macro_indicators` 明示 CPI 為指數水準非年增率、`observation_date` 非發布日。與 `docs/market-research.md` 描述一致。

## 3. 授權查核（發現，未修改）

- `/mcp` 於 `worker/index.ts:33` 直接交 `handleMcp`，**應用層沒有身分檢查**；`app/chatgpt-auth.ts` 雖有 `getChatGPTUser`／`requireChatGPTUser`，但全庫無任何檔案 import 它。
- 因此 12 工具的存取控制完全依賴 Sites 私人託管（平台層授權），工具層與 `/api/portfolio`、`/api/comparison` 皆無 `401` 攔截。與 `docs/market-research.md`「正式存取須經 Sites 私人授權」一致，但屬單點依賴：一旦託管層改為公開，私人持倉即無第二道防線。
- 本次未改動，僅記錄為 RC 風險；是否加回 `requireChatGPTUser` 由 PM 裁決（會影響站內頁面取數，需另開工作包）。

## 4. 真實回傳對照（未執行）

**結論：無法驗證，原因具體如下。**

- 本終端沒有正式私人 MCP 的授權途徑：無 Sites CLI、無部署端點紀錄、無相關憑證或環境變數；`work/2026-11-30/v18-probe` 的 `.openai/hosting.json` 只有 `project_id` 與 `d1/r2/capabilities`，不含呼叫位址。
- 本機僅有 `127.0.0.1:5173` 的 vite 開發伺服器（`node .../vite/bin/vite.js`），其資料來自本機 binding，屬「Sites DB／本機模擬」，依單不得替代正式 MCP。
- 代理 PM 另查正式 Sites 設為 custom，已配置 MCP 連線。正式站與 MCP URL 的匿名請求均回 HTTP 401。已授權的帳號呼叫和歷史基準仍未驗證。具體預期值留在本機 `rc-t1t-backend.md`。

連線後的最小核對清單（皆唯讀）：

| 目標值 | 呼叫 | 判讀 |
|---|---|---|
| 持倉總數及市值 | `get_portfolio_summary {asOf:"2026-11-27"}` | 比對頂層 `positionCount`、`marketValueTwd` |
| ETF 及基金 | 同上 | 比對 `counts.etf`、`counts.fund` |
| 指定 ETF | `list_holdings {asOf, code}` | 核對精確代碼、`kind` 及持有單位數 |
| 重複列 | `list_holdings {asOf}` | 同 `code` 出現多列時，`count` 與列數是否如預期；不得自行合併 |

## 5. 隔離測試結果（本機，合成資料）

`node --test tests/<x>.test.mjs`，逐支執行、間隔 4 秒：

| 檔案 | pass | fail |
|---|---|---|
| site-mcp | 1 | 0 |
| market-mcp | 11 | 0 |
| analytics-mcp | 16 | 0 |
| market-overview | 11 | 0 |
| portfolio-exposure | 19 | 0 |
| 合計 | 58 | 0 |

**環境觀察（非程式缺陷）**：連續無間隔執行時，`tests/site-mcp.test.mjs` 偶發 `MiniflareCoreError [ERR_RUNTIME_FAILURE]`（Workers runtime 起不來），單獨重跑即通過；同批連跑時 `market-overview` 亦曾偶發失敗。建議驗收腳本逐支執行或加重試，不要據此判定回歸。

## 6. 建議

1. 正式 MCP 連線與 §4 核對，需由具 Sites 授權的終端執行；本包不代為宣稱通過。
2. 授權單點依賴（§3）建議另開工作包評估，不要在 RC 期間改動。
3. 驗收腳本改為逐支執行，避免 Miniflare 冷啟動誤判。

## 7. 建議 Commit 訊息

```
docs(v23): add RC backend/MCP verification for 12 tools

- audit five portfolio + four market + three analytics tools: read-only, shared sources
- record that no authorized private MCP connector exists in this terminal
- list post-connection checks for the 2026-11-27 historical baseline
- note hosting-level-only authorization and flaky Miniflare cold start
```
