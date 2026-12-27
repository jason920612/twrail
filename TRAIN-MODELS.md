# 車模圖鑑

在列車詳情按「查看代表車型」或「查看車模圖鑑」。滑鼠或觸控拖曳可旋轉，滾輪可縮放。「車頭特寫」和「側面全景」可快速改變取景。沙盒與日本全國展示支援替換外觀，原本的時刻、路徑、載客量與車廂數不變。

## 模型如何選用

src/fleet.js 依列車類別和路線選擇代表車型。車次回報通常不含當日配車，畫面無法確認實車型號、改造批次、編組或特殊塗裝。未建立對應的車種使用通用模型。圖鑑及地圖共用 src/coach.js 產生的車體網格，沒有下載第三方車模或將照片當成貼圖。圖鑑展示先頭車，行駛時另外產生中間車和尾車。車體尺寸、燈組、外觀色帶與設備位置按比例近似，未經原廠工程圖驗證。

## 外觀照片參考

- [台灣高鐵 700T](https://commons.wikimedia.org/wiki/File:THSR_700T_126-12_20130807.jpg)
- [台鐵 EMU3000](https://www.hitachi.com/rd/research/design/product/taiwan_tra/index.html)
- [台鐵 EMU900](https://commons.wikimedia.org/wiki/File:TRA_ED9092_at_Platform_2B%2C_Baifu_Station_20220313.jpg)
- [台鐵 TEMU1000 太魯閣](https://commons.wikimedia.org/wiki/File:TRA_TEMU1000_at_Hualien_Station_20070123.jpg)
- [台鐵 TEMU2000 普悠瑪](https://commons.wikimedia.org/wiki/File:TRA_TED2031_northbound_leaving_Xizhi_Station_20160829.jpg)
- [台北捷運 C381](https://commons.wikimedia.org/wiki/File:A_Taipei_Metro_C381_train_approaching_Fuxinggang_Station.jpg)
- [JR 西日本 225 系](https://tetsusha.blog.jp/archives/18512969.html)
- [JR 大阪環狀線 323 系](https://commons.wikimedia.org/wiki/File:323%E7%B3%BB%E9%9B%BB%E8%BB%8A%28%E5%A4%A7%E9%98%AA%E5%9F%8E%E5%85%AC%E5%9C%92%E9%A7%85%29.jpg)
- [新幹線 N700S](https://toyokeizai.net/articles/-/364236)
- [新幹線 E5 系](https://commons.wikimedia.org/wiki/File:Series-E5-U2_Hayabusa-30.jpg)
- [都營淺草線 5500 形](https://www.kotsu.metro.tokyo.jp/pickup_information/news/subway/2019/sub_i_201909198759_h.html)
- [沖繩單軌 1000 形](https://commons.wikimedia.org/wiki/File:Okinawa-Monorail_Series1000-1207.jpg)
- [新幹線 E7 系](https://trafficnews.jp/photo/131705)
- [九州新幹線 800 系](https://railway-catalog.com/01/0101800.html)
- [台鐵 E1000 推拉式自強](https://commons.wikimedia.org/wiki/File:TRA_E1000_Push-pull_Express_train_on_the_Western_Line.jpg)
- [文湖線 VAL 256](https://commons.wikimedia.org/wiki/File:A_Taipei_Metro_VAL_256_train_approaching_Zhongxiao_Fuxing_Station.jpg)

照片僅供造型比對，權利由各原作者保有。公開專案不包含參考照片。
