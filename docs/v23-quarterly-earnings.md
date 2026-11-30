# V23 單季獲利驗證

t1v 新增研究頁單季獲利區及唯讀行情端點。`GET /api/market/earnings?symbol=AAPL&as_of=YYYY-MM-DD` 只讀固定的 `v23/quarterly_earnings.json`。匯入的日期保留單季期間和申報日，查詢不傳出截止日後才申報的資料。淨利與稀釋每股盈餘保留申報幣別，不合併不同上市標的、不同幣別或累計期間。

PM 用 Apple FY2026 第三季 10-Q 的三個月欄位在隔離 R2 驗單季淨利 **USD 29,789 百萬**、稀釋 EPS **USD 2.02**。截止到申報前一日回 `unavailable`，申報當日才可讀。 [SEC 申報索引](https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/0000320193-26-000020-index.htm) · [SEC 10-Q](https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/aapl-20260627.htm)

候選的合成測試另覆蓋單季期間、全年或累計篩除、缺值、空快照、修正版及申報日控制。正式 R2 未輸入季度財報，MOPS 網頁的機器供應通道與持續更新方式仍待核對。無額外 MCP 工具，原本十二個工具維持唯讀。
