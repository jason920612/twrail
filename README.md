# TWRAIL

[繁體中文](#啟動) · Taiwan and Kansai train radar, route planner and simulation sandbox

用 [Codelang](https://github.com/jason920612/codelang) 計算列車運動、區間學習、偏移風險、轉乘餘裕和模擬營運。瀏覽器以 MapLibre 和 Three.js 繪圖，Node.js 在本機取得資料、快取班表及管理校正。這是可執行的開發版，提供推估和情境模擬。實際搭乘請以營運公司公告為準。

## 啟動

安裝 Node.js 24 後，Windows 雙擊「啟動TWRAIL.cmd」。其他平台在專案根目錄執行以下指令。

```sh
npm ci
npm start
```

在瀏覽器打開 <http://127.0.0.1:5173>。要使用完整功能，請保持本機服務運作。地圖與班表需要網路連線。請勿直接將開發伺服器對外開放。GitHub 倉庫提供原始碼，純靜態託管無法執行資料服務。

- **列車雷達**　選台灣或日本，按車次或車站搜尋。點選列車後選「追蹤」觀看 3D 編組，選「車頭」或「車窗」切換鏡頭。拖動地圖可解除跟隨。
- **乘車**　依當前世界時間查詢，最多轉乘兩次。候選方案可按抵達時間、轉乘次數或距離估價排序。選「地圖與到站提醒」可在頁面開啟時追蹤行程。估價與轉乘分數僅供模擬。
- **時間軸**　拖動時間或使用日期按鈕回看本機已有的資料。台鐵可載入 ODS 提供的其他日期。歷史快照只涵蓋服務運行期間，無觀測時以可用班表推算。日本的未來停靠順序是根據目前區間延伸的模擬。
- **沙盒**　可複製目前或歷史畫面、保留空路網，或從一站自訂建設。由控制台加開班車、封站、設號誌、管理 AI 公司、資金與維護規則。選取列車可設定動力、煞車、車門、月台及停留時間。停用自動調度時，請手動放行。存檔依世界名稱放在瀏覽器 localStorage，同名會覆寫。離開前請儲存。
- **分析與資料**　檢視樣本、區間行駛時間、候選模型表現、已知延誤與最近校正。實際測量和沙盒觀測各自更新，沙盒不寫回真實模型。

## TDX 與用量

沒有 TDX 也能使用台鐵班表、JR 動態與沙盒。Windows 使用 PowerShell 7 執行「設定TDX.cmd」，依序輸入 Client ID 與 Client Secret。兩者以 SecureString 和 Export-Clixml 儲存到專案外的 %LOCALAPPDATA%\TWRAIL\tdx.xml。只在同一 Windows 帳戶及電腦上使用。再次執行可以更新。勿把此檔案、金鑰或權杖公開。也支援在伺服器程序設定 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET，請勿使用 VITE_ 前綴。

服務每 61 秒**本機評估**偏移風險。開分頁、拖曳時間、重整畫面都不直接觸發 TDX。班表與最新延誤估計是兩個獨立來源。

1. 找出班表中正在運行的列車。完全沒有觀測時，以一次全台校正建立基準。
2. 依資料年齡、歷史區間誤差、嚴重誤點比例和最近一次校正的偏差估算風險。每次校正按相同車次比對新回報與先前推估，記錄估值超過相容區間 15 秒的比例，僅作為風險訊號。依年齡及波動分組，以 Codelang 的 drift 更新平滑後的估計，並保留隨資料老化增加的風險下限。
3. 預設門檻為 55%，兩次自動請求至少間隔 5 分鐘，每台伺服器每天最多 48 次嘗試，依台灣日期計算。HTTP 429 會延長等待時間。這些是應用程式的保守設定，請以 [TDX 會員方案](https://tdx.transportdata.tw/pricing) 確認實際額度。用量計數不涵蓋其他程式、授權請求或同一金鑰的其他部署。
4. 優先以連續分鐘回報和班表估算可追回的延誤。無法配對時，五分鐘後逐漸降低既有誤點。初始風險門檻與衰減係數是工程假設，未完成長期機率校準。風險分數衡量延誤估值的偏移，無法換算成 GPS 距離。
5. 區間模型依車種和起訖站記錄觀測秒數。新的加權估計需在下一筆獨立觀測優於舊值才會採用。保存最近十個舊值。模型及快照放在 local/，由使用者管理保留期限。

詳細方法及本機回測見[從分鐘回報推估秒數](PREDICTION.md)。

## 到站預測目標

每筆到站預測的絕對誤差目標是 **≤ 15 秒**。尚未證明符合此要求。[TDX 資料指引](https://motc-ptx.gitbook.io/tdx-zi-liao-shi-yong-kui-hua-bao-dian/data_notice/public_transportation_data/rail_data) 提醒即時看板有資料延遲。班表、分鐘級誤點、輪詢接收時間和 JR 區間回報都不當成秒級實際到站事件。

後端在每班下一個預估到站前 60 至 300 秒之間保存首次預測，後續修正不改寫評分基準。分析面板顯示最近一萬筆可驗證紀錄的達標數、樣本數、P95、最大誤差、待到站與缺實測筆數。缺少實測時保留 24 小時等待配對。紀錄在 local/precision-tw.json 與 local/precision-jp.json，沙盒完全排除。

具備授權的獨立秒級到站來源可持續追加至 local/arrivals-tw.jsonl 或 local/arrivals-jp.jsonl，每列一個物件。欄位 type 固定為 arrival，day 為當地營運日 YYYYMMDD 字串，train 為車次字串，station 為 network.json 的站點代碼，actualMs 為 UTC Unix 毫秒，precisionMs 必須大於 0 且不超過 1000，source 為來源標識。只接可信實測，程式無法獨立證明外部檔案真實性。後端自動核對、去重，並按車種和站點學習時間偏差。候選修正須在新觀測改善，累積至少三筆後才套用於未來預測。評分不截斷原始誤差。

## 覆蓋與資料限制

- [台鐵 ODS 每日班表](https://ods.railway.gov.tw/tra-ods-web/ods/download/dataResource/railway_schedule/JSON/list)、[站點](https://ods.railway.gov.tw/tra-ods-web/ods/download/dataResource/0518b833e8964d53bfea3f7691aea0ee) 和 [TDX 列車動態](https://data.gov.tw/dataset/161161)。收入台鐵主要幹線及部分支線。公開班表每日快取，TDX 用於校正延誤。其他城市軌道仍未完整涵蓋。
- 台灣高鐵全線 12 站。使用 [TDX 高鐵每日班表](https://tdx.transportdata.tw/api-service/swagger/basic/268fc230-2e04-471b-a728-a726167c1cfc) 和 [高鐵標準車廂全票票價表](https://www.thsrc.com.tw/ArticleContent/743c51ac-124d-4b1a-a57b-1fd820848032)。快取以台灣日期為準，當日缺班表時最多自動請求一次，共用每日 48 次的預算。台鐵校正優先，快取前或無金鑰時可見高鐵路網，但沒有當日高鐵列車。高鐵位置依表定時間估算，不含臨時異動。票價為重建路網時讀取的標準對號座全票，混合路徑其他段仍屬試算。
- [台北捷運進站回報](https://data.taipei/dataset/detail?id=6556e1e8-c908-42d5-b984-b3f7337b139b)及[出入口座標](https://data.taipei/dataset/detail?id=cfa4778c-62c1-497b-b704-756231de348b)，來源為台北捷運公司、台北市資料大平臺，依政府資料開放授權條款第 1 版使用。包含文湖、淡水信義、松山新店、中和新蘆及板南線。每 31 秒取一次進站資料，不消耗 TDX 額度。北捷暫編車次使用目的地及相鄰站序推估。台北車站、南港、松山、板橋與萬華附近可步行銜接台鐵。
- [JR 西日本列車走行位置](https://www.train-guide.westjr.co.jp/) 涵蓋京都、神戶與山陽、北陸與琵琶湖、寶塚、大阪環狀、奈良、湖西、東西、學研都市、大和路、夢咲及嵯峨野共 12 條走廊的部分區間，共 228 站。每 61 秒分批讀取，獨立保留各來源更新時間。跨線同車次取最新位置，依方向、目的地和交會站推演後續路徑。首次區間回報由中點起算，連續回報同一區間時沿用推估進入時間。到達路網邊界後停止延伸。尚無日本全國時刻表，快速列車可能通過模型列出的站，模擬結果不保證可搭乘。公開倉庫不含即時列車回報，使用及再利用請先確認[來源條款](https://www.train-guide.westjr.co.jp/terms.html)。
- 日本路網由[國土交通省「国土数値情報（鉄道データ）」2025 年版](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html)加工製作。將車站線段中心與站間軌道連接，共站合併為一個轉乘節點，未區分實際月台或上下行股道。手柄山平和公園站依 [OpenStreetMap 位置](https://mapcarta.com/ja/W1488882217)投影至既有山陽線。
- 台灣路網以 [OpenFreeMap](https://openfreemap.org/) 的 OpenStreetMap 鐵路向量資料與站點近似連接。路網資料 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)，依 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供。缺少連線時用直線補足。不能據此判定實際股道、列車編組、號誌或月台。3D 使用程序化車廂、建築及簡化鐵道，含長鼻高鐵、城際、區間、捷運及 JR 編組，不含實車精密模型或真實駕駛室。
- 沙盒採秒級簡化物理、區間占用、月台預約及乘客群組需求估計。調度優先分數與 AI 公司定時發車用於情境比較，未作正式聯鎖或營運最佳化驗證。

## 開發與重建

已包含 public/rail.wasm 和 public/network.json。使用 npm test 驗證核心模型、校正條件、路徑與沙盒隔離。使用 npm run build 產生前端封裝，npm run preview 可啟動帶有本機資料服務的預覽。

修改 core/rail.cl 後，以 CLC 指向支援 emit-module 的 Codelang clc 可執行檔，以 CLANG 指向包含 wasm-ld 的 LLVM clang。執行 npm run core，先由 Codelang 嚴格驗證，將每個入口輸出成 C 模組，再由 Clang 編譯到 wasm32。建置用的暫存檔均在 local/。開發使用 Codelang 儲存庫版本 c6072806b5e7b91a1ec4940c1c6c6106f968e7f5。執行 npm run network 可以重建站間路徑，需要網路連線與 tar 指令。

列車接近相鄰站時，依相同區間的前車估算額外等待，已有直接回報的車次優先。JR 各路線依行駛方向及車種統計下一個回報站，至少三次觀測後顯示歷史比例。稀疏回報可能跳過中間停站。

### 駕駛室與車窗

選列車後按「車頭」查看前方軌道，按「車窗」側望，按 Esc 回外部視角。即時世界顯示推估速度與距離，沒有實際號誌資料。沙盒可切換手動和自動，使用控制桿或 ↑ ↓ 增減動力與煞車，0 惰行，空白鍵急煞。號誌限制開啟時需進站停妥才可開門。煞停距離依模擬減速度計算，場景以簡化軌道與建物呈現。
