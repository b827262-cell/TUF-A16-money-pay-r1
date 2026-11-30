# 連薪總署 V23 本機使用指南

本機候選位於 work/2026-11-30/v18-probe，使用專案已安裝的相依套件。正式 Sites、私人 MCP 與市場資料更新尚待驗證。

## 在 Windows 重跑隔離驗收

從專案根目錄執行。整合測試會建立一次性的合成 D1 和 R2 資料，不會寫入正式環境。

```powershell
Set-Location work/2026-11-30/v18-probe
node ../../../node_modules/vinext/dist/cli.js build
node ../t1w-v23-check.mjs
node ../pm-v23-browser-check.mjs
```

## 頁面

| 頁面 | 可執行的操作 |
| --- | --- |
| /market | 按交易日查看指數、法人現貨、台指期及台美 VIX。技術卡提供近三個月指數收盤回撤、RSI、MACD、法人五日及同時點期現價差。缺配對或樣本不足時明示。 |
| /research | 搜尋八個指數與台美 VIX，最多追蹤八檔。比較只使用同交易日且兩邊都有漲跌幅的資料。季度獲利依申報日期查詢單季淨利與稀釋 EPS，保留申報幣別。 |
| /exposure | 依資產分類、投資地區與計價幣別查看市值。ETF 成分依合適日期計算已揭露與未知市值，維持原始權重。 |
| /risk | 依查詢日讀取歷史集中度與快照市值回撤，再以手動假設衝擊估計台幣損益及未覆蓋市值。快照回撤可能含資金進出。 |

網站與 MCP 共用市場快照。本機共 12 個 MCP 工具，均為唯讀查詢。總經涵蓋 Fed 目標區間、有效利率、CPI、PCE、2／10 年期美債與美元兌台幣。投組頁使用既有站內資料服務，正式存取須經 Sites 私人授權。候選測試只使用隔離資料。

## 準備本機行情快照

從外層專案根目錄執行現有採集器，再以候選工具打包。指定新的輸出目錄。此流程只產生本機檔案。

```powershell
python -B scripts/market/backfill.py --from 2026-11-26 --to 2026-11-27 --source taiwan-close --source CBOE_VIX --source institutional > market-observations.jsonl
node work/2026-11-30/v18-probe/scripts/market/build-snapshots.mjs --input market-observations.jsonl --out-dir local-market-output
```

已驗證的本機公開樣本涵蓋 TWSE、TAIFEX、Cboe。Nikkei 收盤另以個人本機樣本驗證，資料仍依來源使用範圍。其他市場、ETF、總經可用性取決於實際供應的快照；缺資料的畫面保留缺項與來源狀態。合成驗收數字與實際持倉分開。

正式 Sites 尚未部署此候選。2026-11-27 的持倉基準仍待實際連接私人 MCP 後核對。
