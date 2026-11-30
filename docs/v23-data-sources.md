# V23 RC｜資料來源與授權稽核（t1y，唯讀盤點）

- 基準：`work/2026-11-30/PLAN.md`、`docs/market-research.md`、`lib/market-mcp.ts`、`lib/analytics-mcp.ts`、`lib/research-market.ts`、`scripts/market/build-snapshots.mjs`。
- 方法：僅公開 HTTP GET 小量取樣，只看狀態／標題；**未存觀測值、未用憑證、未讀持倉、未改程式／Git／DB**。分級：已實測＝本機 GET 200/有效 JSON/HTML；文件已核＝官方頁可達但條款未逐條確認；阻塞＝403/逾時/短回應/404。

## 1. 指數（日／韓／中／港／美）

| 項目 | 官方原始來源 | 取得方式／時效 | 時區 | 頻率 | 授權／費用 | 可用性 |
|---|---|---|---|---|---|---|
| 日 N225 | Nikkei Indexes `https://indexes.nikkei.co.jp/en/nkave/index/profile?idx=nk225` | 官網頁面；延遲／收盤，非即時 API | Asia/Tokyo（contract `market-mcp.ts:10-19`） | 日（交易日） | 商業使用／授權需向 Nikkei 確認；費用未公開 | 已實測 GET 200，標題「Index Information - Nikkei Indexes」；條款頁未逐條核 |
| 韓 KOSPI | KRX `https://global.krx.co.kr` | 官網入口；delay／close，未提供可用 API | Asia/Seoul | 日 | KRX 使用條款需確認；費用未公開 | 已實測 GET 200；數據端點未核 |
| 中 SSE | 上海證券交易所 `https://www.sse.com.cn` | 官網；close／歷史 | Asia/Shanghai | 日 | 使用條款需確認；費用未公開 | 已實測 GET 200；API 端點未核 |
| 港 HSI | Hang Seng Indexes `https://www.hsi.com.hk/eng/indexes/all-indexes/hsi` | 官網指數頁；close／延遲 | Asia/Hong_Kong | 日 | 授權頁 `/eng/about/licensing/` 回 404；費用未公開 | 已實測 GET 200；授權阻塞 |
| 美 SPX／DJI | S&P Dow Jones Indices 官方頁 | 官網；close／延遲 | America/New_York | 日 | 指數授權需洽 S&P DJI；費用未公開 | **阻塞**：GET 403（兩頁皆 Error），不可直接抓取 |
| 美 IXIC | Nasdaq `https://www.nasdaq.com/market-activity/index/comp` | 官網行情頁；即時／延遲依頁示 | America/New_York | 日 | Nasdaq 條款需確認；費用未公開 | 已實測 GET 200 |
| 台 TAIEX | TWSE `https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST` | JSON 月季表；close／歷史，非即時 | Asia/Taipei | 日 | 官方條款頁 404，需另核；費用未公開 | 已實測 GET 200 JSON（contract 已用） |
| 美 VIX | CBOE CSV `https://cdn-api.cboe.com/api/global/us_indices/daily_prices/VIX_History.csv` | 公開 CSV；close／歷史 | America/New_York | 日 | Cboe 條款頁可達但未逐條核；費用未公開 | 已實測 GET 200 CSV |
| 台 VIX | TAIFEX `https://www.taifex.com.tw/cht/7/vixDaily3MNew`（原始檔目录 `.../vix/log2data/`） | 月度 txt；close／歷史 | Asia/Taipei（含 +08:00 時刻） | 日 | 官方條款未核；費用未公開 | 說明頁 200；直接目录 GET 404/不可列舉，需按月份檔名取 |

## 2. ETF 發行商／成分

| 項目 | 官方來源 | 取得方式／時效 | 時區 | 頻率 | 授權／費用 | 可用性 |
|---|---|---|---|---|---|---|
| iShares／BlackRock | `https://www.ishares.com/us` | 官網基金頁／成分檔，依生效日 | 依基金（多為 America/New_York） | 日／生效日 | 授權需洽發行商；費用未公開 | 已實測首頁 200；成分檔需逐檔與 session 確認 |
| 元大投信 | `https://www.yuanta.com.tw` | 官網 ETF 頁／持股公布 | Asia/Taipei | 日／生效日 | 授權需洽發行商；費用未公開 | 已實測首頁 200；成分 EXPORT 未核 |
| 國泰／富邦／群益等 | 各發行商官方 ETF 頁 | 同上 | Asia/Taipei | 日／生效日 | 未核 | 官方文件已核（存在）， API 可用性未測 |

- 契約現況：`get_etf_exposure` 透過 `readSnapshot` 讀取 `v17/etf_constituents.json`，成分按精確代碼及生效日選擇。同日來源或版本互斥時回 `unavailable`。此稽核未驗證正式 R2 已接發行商成分檔。

## 3. 企業季度獲利原始申報

| 項目 | 官方來源 | 取得方式／時效 | 時區 | 頻率 | 授權／費用 | 可用性 |
|---|---|---|---|---|---|---|
| 美 10-Q／10-K | SEC EDGAR `https://www.sec.gov/edgar/search/` | 原始申報，歷史；非即時 | America/New_York | 季 | 公開申報；fair-access 需宣告 UA，費用未公開 | **阻塞**：GET 403「Request Rate Threshold Exceeded」；未用憑證／個資，故不重試 |
| 台季度財報 | MOPS `https://mops.twse.com.tw/mops/web/index` | 原始申報，歷史 | Asia/Taipei | 季 | 使用條款需確認；費用未公開 | **阻塞**：僅回 65 bytes（需瀏覽器／anti-bot），未取得可用 JSON |

## 4. Fed／CPI／PCE／美債／匯率

| 項目 | 官方原始來源 | 取得方式／時效 | 時區 | 頻率 | 授權／費用 | 可用性 |
|---|---|---|---|---|---|---|
| Fed 利率 | Federal Reserve H.15 `https://www.federalreserve.gov/releases/h15/` | 官方 release；歷史／最新公布，非即時 | America/New_York | 日（部分月頻） | 官方公布；授權條款未逐條核；費用未公開 | 已實測 GET 200 |
| CPI | BLS `https://www.bls.gov/cpi/` | 官方公布；歷史 | America/New_York | 月 | 官方公布；條款未核；費用未公開 | **阻塞**：GET 403 Access Denied |
| PCE | BEA `https://www.bea.gov/data/personal-consumption-expenditures-price-index` | 官方公布；歷史 | America/New_York | 月 | 官方公布；條款頁 404；費用未公開 | 已實測 GET 200 |
| 美債 | Treasury Daily Treasury Rates `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?...` | 官方TextView；歷史／每日 | America/New_York | 日 | 官方公布；條款頁 404；費用未公開 | 已實測 GET 200 |
| 匯率 | Federal Reserve H.10 `https://www.federalreserve.gov/releases/h10/` | 官方 release；觀測日≠發布日 | America/New_York | 日／週 | 官方公布；費用未公開 | 已實測 GET 200 |
| FRED 中介 | `https://fred.stlouisfed.org/series/FEDFUNDS` | 中介彙整（非原始機關） | America/New_York | 月 | 需註明 FRED；API 條款頁逾時未核 | **阻塞**：GET 逾時；V17 僅使用系列 ID，不依賴本機 FRED 連線 |

## 5. 盤點結論與交付

- 官方可達且可小量取樣：TWSE、TAIFEX 說明頁、CBOE CSV、Nikkei、KRX、SSE、HSI、Nasdaq、Fed H.15/H.10、BEA、Treasury、iShares、元大。
- 阻塞不得冒充可用：S&P DJI／DJI 403、SEC EDGAR 403、BLS 403、FRED 逾時、MOPS 65 bytes、TAIFEX VIX 檔目录 404。
- 所有Fetch均無憑證、無個資、無持倉；未下載或轉存受限觀測。合成/測試值不得當正式行情。
- 單檔清單：僅本檔 `docs/v23-data-sources.md`（無程式、Git、DB 變更）。
- 測試證據：上表狀態碼／標題即本輪公開 GET 記錄；未執行 build/test，因本工作包只做來源盤點。
- 建議 Commit 訊息：`docs(v23): audit official market, ETF, filing and macro sources with availability and licensing status`

## 6. 實值樣本（代表性事實，不轉存原網頁）

| 樣本 | 觀測日／申報日 | 可取代表事實 | 通道 | 授權／費用 | 狀態 |
|---|---|---|---|---|---|
| 群益 00982A 投資組合 `https://www.capitalfund.com.tw/etf/product/detail/399/portfolio` | 頁面未標成分生效日；僅見「最新預估淨值」日 2026/11/30、下載輸入日 2026/12/01（生效日需向發行商確認） | 2454 聯發科 9.19%、2330 台積電 8.82%、3105 穩懋 8.29%、6531 愛普* 6.14%、6139 亞翔 6.04%（前五檔） | 發行商官網公開頁，HTTP GET 200 HTML | 發行商條款未逐條核，費用未公開 | 已實測頁面可讀；**成分生效日未驗**，不得標為當日官方覆蓋 |
| Apple 10-Q `https://www.sec.gov/Archives/edgar/data/320193/000032019326000020/aapl-20260627.htm` | 會計期間 2026-06-27（FY2026 Q3）；申報日 2026-07-31，Accepted 06:01:02，accession `0000320193-26-000020` | 單季淨利 US$29,789 百萬；稀釋 EPS US$2.02（three months ended 2026-06-27） | SEC EDGAR 公開申報；直接 GET 403（需宣告 UA），webfetch 通道可讀 | 公開申報；fair-access 需宣告 UA，費用未公開 | 已實測可核對；未用憑證／個資，未存原頁 |

- 上述僅摘錄代表性事實，未轉存發行商／SEC 原網頁，未讀用戶持倉，未接 API Key；合成值不得與此混用。

## 7. 指數條款／API 狀態補核

| 來源 | 條款／API 狀態 |
|---|---|
| Nikkei（日） | `https://indexes.nikkei.co.jp/en/nkave/license/` 200；`.../nkave/archives/file/terms_of_use_en.pdf` 200（application/pdf）。費用與商業授權範圍未逐條核／未公開 |
| KRX（韓） | global.krx.co.kr 200；API 說明頁 `GLB090201000000.jsp` 404 → API 狀態阻塞，無可用免金鑰端點證據 |
| SSE（中） | 官網 200；報價頁 `/market/marketdata/quotation/` 404 → API 端點未取得，條款未公開 |
| HSI（港） | 指數頁 200；`/eng/about/licensing/` 與 `/eng/about/terms-conditions/` 均 404 → 授權頁阻塞，費用未公開 |
| 美股 | S&P DJI 指數頁／條款頁 403；Nasdaq 官方 API `https://api.nasdaq.com/api/quote/COMP/info?assetclass=index` 200 JSON（免金鑰可取），但條款頁未核 |

- 更新建議 Commit 訊息：`docs(v23): add 00982A and Apple 10-Q sample facts with index licensing status`

### PM 交叉核對

- 日經官方區分展示與非展示用途。官方日 CSV 曾用於本機個人驗收。未核准供應網站或 MCP 的授權。 [Nikkei 授權](https://indexes.nikkei.co.jp/nkave/license/index.en.html)
- KRX 公告 KOSPI 日報價 API。另有韓國公共資料通道，官方說明是次一營業日更新，屬 KOGL 第 4 類。兩者皆未在候選接供應資格或憑證。 [KRX API](https://openapi.krx.co.kr/contents/OPP/INFO/service/OPPINFO004.cmd) · [韓國公共資料入口](https://www.data.go.kr/en/data/15094807/openapi.do)
- 上交所公布實時 L1/L2 與歷史授權產品，恒生發布明列收市資料產品和費用，價格取決於資料期間與用途。兩者皆未驗正式訂閱。 [SSE 資料產品](https://english.sse.com.cn/markets/dataservice/products/) · [恒生資料訂閱](https://www.hsi.com.hk/static/uploads/contents/en/products/data_subscription/pdf_eng.pdf)
- S&P 500 與 Nasdaq Composite 的 FRED 頁顯示每日收盤及權利人要求。公開頁可查，不據此取得散布或正式展示授權。 [S&P 500](https://fred.stlouisfed.org/series/SP500) · [Nasdaq Composite](https://fred.stlouisfed.org/series/NASDAQCOM)
- PM 另外以 FRED 的官方 CSV 取得 356 筆 2026-09-01～11-27 實際觀測，八個序列全部經隔離 MCP 讀通。CSV 未提供逐筆發布日，工具保留 `null`。 [Fed 有效利率](https://fred.stlouisfed.org/series/FEDFUNDS) · [CPI](https://fred.stlouisfed.org/series/CPIAUCSL) · [PCE](https://fred.stlouisfed.org/series/PCEPI) · [10 年美債](https://fred.stlouisfed.org/series/DGS10) · [美元兌台幣](https://fred.stlouisfed.org/series/DEXTAUS)
