# V23 RC2 最小可行送審版

- 守住最近 168 小時的最新行情上限。超期無可用值時回 `unavailable`。已驗證日曆可判 `stale`，日曆涵蓋不足時顯示 `unknown`。
- 網站與 MCP 共用行情狀態，歷史查詢保留原有路徑與資料。個人庫存、交易及歷史日線維持原保留政策。
- 清理改為離線乾跑。輸入獨立環境的 JSON 物件盤點（每列 `key`、UTC `expires_at`、`size` bytes），執行 `node scripts/market/audit-shortterm.mjs inventory.json`。結果只回報確認過期的筆數和容量。剛好 168 小時仍保留，非短期命名空間受保護，無效時間列為未知。
- MVP 分支只包含讀取與離線盤點。自動實刪及排程留在原 RC2 工作支線，正式資料、Sites 權限與排程設定未動。
