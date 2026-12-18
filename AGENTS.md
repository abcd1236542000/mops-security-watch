# AGENTS.md

This file provides guidance to coding agents (Claude Code, Codex, Cursor, Copilot, etc.) when working with code in this repository.

## 專案概述

追蹤公開資訊觀測站（MOPS）上市櫃／興櫃／公發公司的資安重大訊息，存成 `data/mops_security_events.csv`，並產生「哪間公司、關係企業、共同廠商出過資安事件」的互動式圖譜 `_site/index.html`。零依賴 Node 18+（`.mjs`），沒有 package.json、build、lint；測試只有廠商抽取一組（Node 內建 `node:test`，零依賴，見〈廠商抽取〉）。

回覆與文件一律用**正體中文（台灣）**，程式註解與 log 也是中文。`README.md` 給外部讀者；本檔給 coding agent；變更歷史在 `docs/CHANGELOG.md`。

## 專案結構

```text
data/   mops_security_events.csv、mops_security_state.json   資料與進度游標（提交進 repo）
src/    程式（見下表）
test/   vendors.test.mjs                                       廠商抽取的驗證（node:test）
web/    graph.template.html                                    圖譜網頁樣板（唯一要手改的網頁檔）
_site/  index.html                                             產物，不提交，經 GitHub Pages 發布
docs/   CHANGELOG.md
```

| 檔案 | 職責 |
|---|---|
| `src/main.mjs` | 抓取的命令列入口與主流程（參數、進度游標、upsert） |
| `src/classify.mjs` | 收錄與分類規則（常數與 `classify`），純函式、不碰網路與檔案 |
| `src/sources.mjs` | 資料來源：OpenAPI 與 MOPS HTML 的取得、解析、`isMopsListPage` |
| `src/csv.mjs` | CSV 讀寫、主鍵 `keyOf` |
| `src/util.mjs` | log／進度列、等待、日期 |
| `src/paths.mjs` | 各檔案位置，以此檔為基準，所以從哪個目錄執行都一樣 |
| `src/vendors.mjs` | 第三方廠商抽取（語法線索）、實體合併、對應上市櫃節點，純函式、不碰網路與檔案 |
| `src/build_graph.mjs` | CSV → 圖譜資料 → 套進樣板，輸出 `_site/index.html` |

## 守則（改程式前先讀）

### 資料

- 不要拿正式 CSV／state 試會寫檔的流程：複製到暫存處，用 `--out`、`--state` 指過去。大量改資料前先備份 CSV——它是歷史資料唯一的完整副本，重抓一年要約 20 分鐘。
- `src/main.mjs` 整輪結束才寫 CSV，中途中斷＝整輪白跑。
- **離線的 `--reclassify --no-api --no-html` 也會重寫 state**：`problems` 被清成空陣列、`lastRun` 更新（每次執行都用「本次的失敗」覆寫 `problems`）。補抓歷史資料時失敗的日子（例如 `MOPS 2023-05-21 失敗`）只記在 `problems`，日常增量不會回頭補它，被洗掉就再也沒人知道那天沒抓到。所以對正式資料重算分類時，`--state` 要指向拋棄式副本，只讓 CSV 寫回正式檔。
- push、公開發布、覆寫正式 CSV 這類對外或不可逆的動作，先問使用者。

### 分類

- 改分類規則（`src/classify.mjs`）後走完整流程：改常數 → `--reclassify --no-api --no-html` → 比對前後分布 → `node src/build_graph.mjs` → 重新發布。既有列的分類不會在一般執行時重算。`--reclassify` 會列出「不再符合收錄條件」的列，**加 `--prune` 才會真的刪除**（先不加 `--prune` 看清單、確認後再刪；刪除前先備份 CSV）。
- 圖譜只認 `src/build_graph.mjs` 的 `CATEGORIES` 三個分類（索引對應 CSS `.c0`–`.c2`；與 `classify.mjs` 的同名常數是兩份，要一起改）；其他分類（如 `其他`）會被樣板的 `evOk()` 濾掉。新增分類要同步改兩處 `CATEGORIES`、樣板的 `CAT_HELP` 與色票（色票需驗證：色盲下相鄰色仍可區分、對比度足夠、淺色與深色模式各自驗證）。

### 抓取

- 不要用「某天有幾列」判斷 MOPS 頁面是否有效，用 `isMopsListPage`（須含「發言日期」表頭）；唯一的例外是日期相符的明確「查無…之重大訊息資料」（`isMopsNoData`）。原因見下方〈資料流〉。
- 日期取本機時區。在 UTC 環境（如 GitHub runner）必須設 `TZ=Asia/Taipei`。

### 圖譜

- 只改 `web/graph.template.html`，不改 `_site/index.html`（產物）。原始碼不要貼入裸的 U+2028／2029，會弄壞 regex 字面值。
- 子公司名稱只依 `及|、` 切分，不可依「和」（會切壞「和泰」）。
- 前端 DOM 文字一律走 `textContent`；連結經 `safeUrl`，只允許 `https://mopsov.twse.com.tw/`。
- 頂列右上角的 GitHub 圖示是樣板裡寫死的靜態 `<a>`（指向本 repo），不經 `safeUrl`；repo 改名或搬家時要同步改這個網址（連同 README 的網址）。

### 廠商抽取

廠商關係由 `src/vendors.mjs` 從重訊文字的語法抽出，**不維護廠商名單**。新廠商出現時不要把名字加進任何清單，要讓規則抽得到。

- **改規則（`src/vendors.mjs`）的流程**：先在 `test/vendors.test.mjs` 補一句合成句（漏抓補正例、誤抓補負例，必要時加歷史實列的黃金案例）並確認它變紅 → 改規則 → `node --test test/vendors.test.mjs` 全綠 → 用同一份 CSV 跑改前（`git show HEAD:src/…` 存成副本）與改後的 `buildGraph`，逐事件比對 `vendors`，**只有預期的列變動**才算完成（做法同〈驗證〉的對照法；不要只看測試綠燈）。
- **新增或修改任何規則後，做突變檢查**：在暫存副本上拿掉那條規則，至少要有一個測試變紅；沒有就代表那條規則沒被保護，補測試。（2026-12-18 實做時就發現「名稱含資安字樣」那條沒有測試，被別條規則掩蓋。）
- **資料更新後**（尤其日常增量抓進新事件）：跑 `node src/build_graph.mjs --report`，看〈廠商關係〉有沒有不像廠商的名稱，看〈有廠商字樣但沒抽到〉有沒有寫得明確的公司名；測試的全表不變式（懸空連結、自連、每則 ≤4 家、名稱須出現在客戶事件原文）失敗時，先判斷是新寫法讓規則誤抓，還是不變式本身該調整，不要直接放寬斷言。
- **刻意保守，寧可漏、不要錯**：名稱只收帶「股份有限公司／有限公司」的全名與英數字裸名；**不收裸的中文詞**（實測「協助處理」「通知」「維運」都會被當成廠商）；協助處理方（資安／鑑識／顧問／檢測／調查／MDR）、子公司、本公司不是肇事廠商。漏抓的代價是少一條線（`--report` 看得到），誤抓是把別人的事件算到無辜的公司頭上。
- **合併只靠「全名相同」與「英文名相同」**。中文簡稱（「以下稱宏碁」）不參與合併，否則不同公司共用簡稱會被併在一起。對應上市櫃節點的界線：發言公司簡稱 ≥3 字、廠商名多出的字 ≤3（「遠東新世紀資訊」不會併進「遠東新」）。放寬任何一個界線都要有測試。
- `VENDOR_PRODUCTS` 只放「文字抽不出公司名、只寫產品名」的別名（目前只有 Commerce Cloud → 91APP），不是廠商名單。
- 黃金案例只用**已過去的事件**（新資料不會改變它們），不要把筆數、日期範圍寫進斷言。歷史列被 `--reclassify --prune` 刪掉時，測試會明確報「找不到」，要換案例而不是刪斷言。
- 測試**沒有接進 CI**（`update.yml`／`deploy.yml` 都不跑）：刻意的，資料更新帶進新寫法時不該讓整條發布流程被擋住。所以提交前要在本機跑。要接進 CI 時，建議只放在 `push` 觸發的路徑，不放在排程呼叫的路徑（未實測）。
- 已知限制：說明沒寫廠商名的事件（「網站代管廠商」「廠商通知」）抽不到，這是資料本身的限制；只寫產品名而不在 `VENDOR_PRODUCTS` 的也抽不到；廠商在不同事件各用不同全名又沒有共同英文名時會變成兩個節點（可見、可手動處理，比誤併安全）。

### 搬檔、改檔名

- 要同步檢查的地方：兩個 workflow、`README.md`、`.vscode/launch.json`（寫死 `src/main.mjs`、`src/build_graph.mjs`，路徑變了 F5 就失效）、各檔頭的用法註解。
- `.vscode/launch.json` 有提交進 repo（`.gitignore` 只忽略 `.vscode/` 裡的其他檔案），Grep 與 `git ls-files` 看得到。但 Grep 工具與 `git ls-files` 都**不會看被 `.gitignore` 忽略的檔案**，所以搬檔後仍用 `grep -rn "<舊名>" . --exclude-dir=.git` 掃一次，並看 `git status --short --ignored` 有哪些被忽略的本機檔，以免漏掉。

## 指令

```bash
node src/main.mjs                      # 日常增量：OpenAPI 取今日 + HTML 從 htmlLastComplete 前一天起補（至少重掃 3 天）；無狀態檔時回補 180 天
node src/main.mjs --backfill 365       # 從今天往前 N 天，連已有的日子都重掃
node src/main.mjs --from 2025-12-06 --to 2026-06-09 --no-api   # 只掃指定區間（含頭尾）；格式 YYYY-MM-DD 或 YYYYMMDD
node src/main.mjs --reclassify --no-api --no-html              # 離線重算既有列的分類，並列出不再符合收錄條件的列
node src/main.mjs --reclassify --prune --no-api --no-html      # 同上，並刪除那些列（--prune 必須搭配 --reclassify）
node src/main.mjs --rescan 7 | --no-api | --no-html | --out <csv> --state <json>

node src/build_graph.mjs               # data/ 的 CSV → _site/index.html（不連網、不改 CSV）
node src/build_graph.mjs --report      # 另外印出子公司／廠商抽取結果供人工檢查

node --test test/vendors.test.mjs      # 廠商抽取的驗證（合成句＋歷史實列＋全表不變式），不連網、不改任何檔
```

預設的 CSV／state／樣板／輸出位置都由 `src/paths.mjs` 決定，與目前所在目錄無關；`--out`、`--state` 可覆寫。環境變數：`GAP_MS`（MOPS 每日請求間隔，預設 3000）、`RETRY_MS`、`TWSE_URL`、`TPEX_URL`。
`--from/--to` 不能與 `--backfill` 併用、`--to` 不能單獨用、不套用 `--rescan`、不會讓進度倒退。

## 驗證

- 廠商抽取有測試：`node --test test/vendors.test.mjs`，規範見〈守則 → 廠商抽取〉。其餘（抓取、分類、圖譜前端）沒有自動化測試，靠下面的對照法。
- 各模組都可單獨 import，`main.mjs`、`build_graph.mjs` 的入口以 `process.argv[1] === fileURLToPath(import.meta.url)` 把關。`classify.mjs` 匯出 `classify`、`FOLLOW_UP`；`csv.mjs` 匯出 `parseCsv`、`saveCsv`、`keyOf`；`sources.mjs` 匯出 `parseMopsHtml`、`normalizeApiRecord`、`isMopsListPage`、`isMopsNoData`、`normDate`、`normTime`、`fetchApi`、`fetchMopsDay`；`vendors.mjs` 匯出 `extractVendors`、`buildVendorIndex`、`VENDOR_PRODUCTS`、`VENDOR_CUE`；`build_graph.mjs` 匯出 `buildGraph`、`subsidiariesOf`。用 `node --input-type=module -e` 動態 import 驗證邏輯（Windows 需 `file:///D:/...` 形式）。
- 改分類或重構後的對照法：同一批輸入跑新舊版，輸出應逐位元相同（`--reclassify` 在副本上跑完 CSV 不變；`build_graph --report --out <副本>` 去掉 `generatedAt` 後雜湊相同）。
- 圖譜視覺檢查用無頭 Edge：`msedge --headless=new --screenshot=… --virtual-time-budget=9000 --window-size=W,H file:///…`。最小版面寬度約 492px；虛擬時間下 CSS transition 會讓「淡化」看似沒生效，測試副本要加 `*{transition:none!important}`。

## 資料流

```text
OpenAPI（TWSE+TPEx，僅最新一天）──┐
                                  ├→ classify → upsert → data/mops_security_events.csv ─→ src/build_graph.mjs ─→ _site/index.html
MOPS ajax_t05st02（逐日 POST）────┘       └→ data/mops_security_state.json（進度游標）       （樣板 web/graph.template.html）
```

### 抓取與入庫（src/main.mjs、sources.mjs、csv.mjs）

- **兩種來源互補**：OpenAPI 無日期參數、只有最新一天，條款為「第51款」格式；HTML 接口可查任何日期，但每列的完整說明、條款與詳細頁參數藏在隱藏欄位 `h{i}0..h{i}8`（`h{i}6` 條款數字、`h{i}8` 說明全文），連結由它們組成。API 來源的列沒有連結，等 HTML 重掃補上。TWSE 欄位名稱尾端有空白，用 `pick()` 取值。
- **`來源` 欄的 `+` 很少見**：只有「既有列缺說明、由後到者補上說明」時才會合併成 `MOPS-HTML+TWSE-API`；既有列已有說明就一律不動，所以 API 先建立的列會一直是單一的 `TWSE-API`（用本機假 API 在 CSV 副本上實測；HTML 補連結那步沒實測）。
- **OpenAPI 的實際角色**（2026-12-07 實測）：現有資料與 git 歷史都沒有任何一列來自 API。它只有最新一天、且比 HTML 慢（當天 HTML 有 5 則、API 4 則；週日的 7 則 API 還沒有），而 HTML 每次至少重掃 3 天，API 能補的 HTML 都已抓到。保留它是當作 MOPS 擋掉 GitHub 的 IP 時的備援（只能補最新一天），不是主要來源。
- **格式**：主鍵 `發言日期|發言時間|公司代號`；CSV 日期為民國年（`115/12/06`），state.json 與命令列用西元 ISO；CSV 為 UTF-8 BOM + CRLF，以 tmp + rename 原子寫入。
- **upsert**：已存在的列不動 `分類`；缺說明時才補 `說明／符合條款` 並把新來源接在 `來源` 後面，缺連結時補 `連結`。
- **MOPS 每天的頁面含「前一日 17:30 以後」的訊息**，週日通常也有資料，列的 `發言日期` 會跨到前一天。所以「某天 0 列」幾乎一定是異常；HTTP 200 的封鎖／維護頁若被當成「當天無重訊」，進度就會越過那天、資料悄悄漏掉。
- **但真的一則都沒有的日子存在**：MOPS 不回空表格，而是回「查無112/05/21之重大訊息資料」（2023-05-21 週日，前一晚週六也沒有；隔天週一的頁面也不含任何 5/21 的訊息，可互相印證）。`isMopsNoData` 把它當有效的零則；**訊息裡的日期必須與請求日期完全相符**，其他沒有「發言日期」表頭的頁面仍判失敗。沒有這一條時，這種日子會永遠失敗，進度游標卡在它前一天，之後每次日常增量都重掃、都標示失敗（連假期間最可能遇到）。
- **進度游標** `htmlLastComplete` 只推進到第一個失敗日的前一天，且最多到昨天。失敗日記在 state 的 `problems`，同一段重跑即補。

### 分類規則（src/classify.mjs）

- **收錄**：`EXCLUDE` 不中主旨，且 `INCLUDE` 中主旨**或** `STRONG_BODY` 中說明**或**（`WEAK_BODY` 中說明且 `CYBER_CTX` 也中）。刻意不限條款——資安事件分散在第 26／21／53／44／51／9 款等。比對前有幾道防誤判：
  - `INCLUDE` 的 `資安` 前面不可接「增／合／投／融／出／獨／募／減／註」（避免「增資安傑特」「合資安排」）；`個資` 後面不可接「本／料／產／源／訊」（「賺一個資本額」「每個資料庫」）；`DDoS` 前後不可緊接英文字母（說明去空白後，專利名稱 `FINGOLIMOD DOSAGE` 會變成 `…MODDOSAGE` 而誤中）。
  - 主旨先剔除 `NAME_NOISE`（公司名稱裡的「資訊安全／資安…有限公司」或「…(股)公司」，如博斯資訊安全股份有限公司、中華資安國際(股)公司）。
  - 說明比對 `STRONG_BODY` 時，被否定的命中不算（`hasPositive`，見下）。常見於 ESG 指標的「未發生重大資安事件」。
  - 裸的「外洩」「遭竊取」太弱（`WEAK_BODY`）：員工洩密、營業秘密訴訟、董事會爭議都會中。同一則說明裡還要有資訊系統語境（`CYBER_CTX`：資安、駭、入侵、資料庫、個資…）才收。
  - 預防語境（`PREVENT_CUE`：防範／避免／因應駭客…，例「防範駭客攻擊等因素驅動營收」「避免資產遭駭客竊取」）只在**收錄判斷**時算否定，**分類時不用**——「為防範會員個資遭不當利用」是事件發生後的善後說明，仍要算個資。「因應」後面接措施／方案／處理等是制式欄位名（「…影響及因應措施」），不算預防。
  - 實體洩漏（`PHYSICAL_LEAK`：氨氣、廢水、鋼瓶氣體、道生油、黃煙、管線…外洩）在比對前先剔除。只列具體物質，**不要加裸的「油」**：會把「中油會員個資外洩」的「油…外洩」剔掉。
- **分類**：單一標籤，對「主旨 + 說明前 300 字」依 `CATEGORIES` 順序先符合者勝出，順序即優先序：`個資外洩`（結果）＞ `委外供應鏈`（原因）＞ `直接攻擊`。廠商造成的外洩因此歸個資外洩，廠商關係改由圖譜虛線呈現。判斷 `委外供應鏈` 前先剔除 `VENDOR_HELPER`（廠商只是「協助／會同／配合／要求／通知」處理，或是事後措施「落實供應商管理」「與供應商系統連結改採離線」，都不是事件的原因；離線／隔離那條限同一子句，「供應商系統遭駭而離線」這種寫法會被誤剔，目前資料沒有）。`個資外洩` 也收「資料揭露」（設定錯誤或駭客宣稱外流後，公司說「疑似資料揭露」）。**看的是「有沒有外洩的指稱或疑慮」，不要求已證實**：「疑似個資外洩」「恐有外洩疑慮」「可能存在…個人資料保護之疑慮」都歸個資外洩（和泰車、智生活 2026-02-12：消基會資安檢測，疑慮未決、影響範圍待確認）；公司已明確否認才不算（智生活 2026-04-01：「並無發生資安及個資洩漏情事」並附檢測合格報告，故為 `其他`）。同一件事前後兩則分在兩類是對的，不要當成誤判去「修」。主旨含「年報」的公告（年報修正）一律 `其他`：「因重大資通安全事件所遭受之損失…」是主管機關規定的欄位標題，不是事件。主旨含「澄清」、說明明講報導「不實」（`DENIAL`：不實報導／報導不實／與事實不符／不符事實／並非事實）且沒有「屬實」的，同樣歸 `其他`（精誠 2025-07-02 澄清「遭駭牽動個資黑市價格」是不實報導，使用者判斷不是資安事件）：否認寫在後面的「其他應敘明事項」，離報導內容裡的「遭駭」遠超過否定視窗，否定句機制抓不到，所以整則判斷。主旨是「說明媒體報導」而非「澄清」的否認不在此規則內（目前全表沒有這種列）。
- **否定句**（`hasPositive`）：收錄與分類都先把說明的所有空白去掉（MOPS 在固定寬度處硬換行，會把詞切開，如「系統維 運廠商」），再逐一檢查命中的關鍵詞——同一子句（以 `，。；：` 為界，`、` 不算）裡、它前面 20 字內有 `NEG_CUE`（沒有／無／尚無／未發生／未發現／不會／排除…）就視為被否定，不算命中；`NEG_LIST`（不含／不包含）涵蓋整個子句；個資類關鍵詞後面接「等無…影響」或「安全…無影響」也算否定。這樣「目前沒有個資、機密…外洩等情事發生」不會被當成個資外洩。`NEG_CUE` 的 `[未不]$` 抓否定詞緊貼關鍵詞的寫法（「客戶資料**未外洩**」，關鍵詞本身是「外洩」，前面的「未」要看視窗的最後一字）；`是否`（「是否曾遭未授權存取」尚未確定，不是已發生）。`NEG_CUE` 刻意**不含**「未經／未授權」（那是事件）、「無法」「未能」「未能完全排除」（不確定不是否認）、「無線／無預警／無人」。
- **`其他`**：與資安有關、但不是事件的公告（例如智生活 2026-04-01 的資安檢測說明、年報修正）。圖譜刻意不顯示，仍留在 CSV。
- `STRONG_BODY` 的「入侵」只收有資安語境的寫法（遭／被…入侵、入侵…系統／網路／伺服器／主機／資料庫），**不收裸的「入侵」**：說明裡的「愛滋病毒入侵過程」（中裕新藥臨床試驗公告）曾因此被誤收。主旨用的 `INCLUDE` 仍保留裸「入侵」。
- 改 `NEG_CUE`、`VENDOR_HELPER` 或關鍵詞後，除了看 `--reclassify` 的變動清單，也要逐筆看被改動列的原文（例：否定詞若漏了「不含」，「受影響範圍不含…個人資料」會被當成個資外洩）。

### 圖譜（src/build_graph.mjs + web/graph.template.html）

- `build_graph.mjs` 把 CSV 轉成 `{nodes, links, events}`，取代樣板中的 `/*__GRAPH_DATA__*/`（需跳脫 `<` 與 U+2028／2029）。前端用 d3 v7.9.0（cdnjs，唯一的執行期外部依賴）。形狀編碼節點類型（圓＝上市櫃、方＝子公司、菱＝廠商），顏色編碼分類；另有表格視圖。
- **關係抽取是啟發式**：子公司用 regex 從**主旨**抽；廠商由 `src/vendors.mjs` 從**主旨＋說明**的語法抽出（「委由／委託 X 提供…」「廠商／供應商 X」＋別名「以下稱」），同一家的不同寫法合併，名稱以某發言公司簡稱開頭者併入該上市櫃節點（91APP、宏碁資訊就是這樣併成同一節點）。規則、界線與品質流程見〈守則 → 廠商抽取〉。`--report` 的〈有廠商字樣但沒抽到〉**涵蓋所有分類**，不只 `委外供應鏈`：廠商造成的外洩會歸 `個資外洩`（見分類規則），只看委外分類會漏掉（寬宏藝術 2026-12-17 就是這樣漏掉的）。廠商節點只在真的有外部關係時才建立；`events[].vendors` 是 `vendorId` 陣列，樣板靠它對到節點。
- **時間分布檢視**（樣板內 `renderTime`，預設的第一個分頁）：噗浪式的時間軸，可左右拖曳、滾輪平移，Ctrl＋滾輪／雙指／＋－鈕縮放。一個點＝一則重訊，同一時段往上堆疊，堆疊高度＝則數（縱軸 `unit` 即每則的高度，點的位置直接對得上刻度）。狀態只有 `T.d0`（畫面左緣的日序）與 `T.ppd`（每天幾 px），時間單位由縮放決定（`autoGran`：≥9px/天用日、≥1 用週、否則月；`RANGE` 是各單位可用的縮放範圍，按單位鈕會把縮放調到適合的程度）。縱軸以整條時間軸的最大值為準，平移時才不會跳動。只套用分類篩選與搜尋，**不套用「期間」**（此檢視隱藏期間鈕，時間軸本身就是期間）；不另設色票，沿用 `.c0`–`.c2`。日期一律用 UTC 的「日序」運算，避免時區位移。平移時只重畫 SVG（rAF 合併），右側面板與標題停手 160ms 後才更新。數量是**重訊則數**，同一事件的後續說明也各算一則（空心點＝`後續說明`），圖上與面板都要保持這個說法。測試用的指標事件在無頭 Edge 可直接 `dispatchEvent(new PointerEvent(...))`。
- 節點 id：上市櫃 `L:<公司代號>`、純廠商 `V:<id>`。節點顏色＝其事件最多的分類（同數取最新）；純廠商沒有自己的事件，沿用其客戶事件的主要分類。

## 部署

- 排程與發布步驟以 `.github/workflows/update.yml`（每 6 小時抓資料、提交，再呼叫 deploy）與 `deploy.yml`（重建 `_site/index.html` 並發布 Pages，不抓資料）為準，設定步驟在 `README.md`，這裡不重複；改動它們時同步改 README。
- 兩個 workflow 的銜接有兩個容易改壞的地方：(1) 機器人用 `GITHUB_TOKEN` 推的 commit **不會觸發** `deploy.yml` 的 push 事件，所以 `update.yml` 必須用 `uses:` 直接呼叫它；(2) 被呼叫時 `actions/checkout` 預設拿的是「觸發當下」的 commit（機器人提交今天資料之前），所以 `deploy.yml` 的 checkout 必須明確指定 `ref: main`，否則部署出去會少一天資料。
- **`deploy.yml` 分成 `build`（建置並上傳成品）與 `deploy`（`deploy-pages`）兩個 job，`concurrency` 放在 workflow 層**（只放 deploy job 的話，兩份 run 的建置與發布順序可能不同，舊成品會蓋掉新的；放在被呼叫的 workflow 最上層，經 `update.yml` 呼叫時照常運作，2026-12-07 手動跑 update-data 實測）。這是為了避開 `deploy-pages` 的偶發失敗：合在同一個 job 時，剛上傳完 0.3 秒就去查，偶爾回「Found 0 artifact(s)」而報 `No artifacts named "github-pages"`（上游 actions/deploy-pages#451，未修；2026-12-07 遇到一次），而且按 Re-run 會再上傳第二份成品、報「Multiple artifacts」。拆開後 `deploy` 失敗時，Re-run 失敗的 job 只會重做 deploy、沿用已上傳的成品（實測：對成功的 run 單獨重跑 deploy，日誌是「Found 1 artifact(s)」、build 沒有重做，成品仍只有 1 份）。**拆 job 能否根治未證實**：這是低頻的偶發問題，上游沒有修正，只有別的 repo 回報拆開後沒再發生；拆開後也還沒遇過真的失敗，所以「Re-run 失敗的 job 能救回來」只實測過成功的情形。若仍失敗：先 Re-run 失敗的 job，不行再用 `gh workflow run deploy.yml --ref main` 開新的 run；要加重試的話只重試 `deploy-pages` 步驟（`continue-on-error` ＋ 間隔 5／20／60 秒），**不可重試上傳**。另有偶發的「Deployment failed, try again later」（拆開前遇過兩次，網站此時仍是上一版），處理方式同上。
- 已定案：公開 repo ＋ GitHub Pages；**不附 LICENSE**（保留所有權利，使用者決定，不要自行新增）。
- 資料只 commit `data/mops_security_events.csv` 與 `data/mops_security_state.json`；`_site/` 列在 `.gitignore`，只經 Pages 發布。`deploy.yml` 的 push 觸發看 `web/**`、`src/**`、`data/mops_security_events.csv`，新增目錄或搬檔時要同步檢查。上線後 Actions 是主要寫入者，本機更新前先 `git pull`，避免 CSV 衝突。
- 現況（2026-12-07）：repo 為 `abcd1236542000/mops-security-watch`，Pages 網址 `https://abcd1236542000.github.io/mops-security-watch/`，已實跑成功（2026-12-08 前都是手動觸發；排程自 2026-12-09 起開始自動觸發，但時間與 cron 設定對不上，見已知問題 6）。MOPS 沒有擋 GitHub 的 IP，但第一次實跑時有一次 30 秒逾時（重試成功）；若之後常逾時，考慮 self-hosted runner。
- 本機在這台 Windows 上 `git push`／`pull` 可能遇到 SSL 憑證錯誤（git 內建憑證包不信任本機網路環境的憑證）；單次加 `-c http.sslBackend=schannel` 即可，不要關閉憑證驗證。
- 舊的私人 artifact（slug `a60023dc-0ef8-43a0-b0be-6d91242570e5`）已被 Pages 取代，不再更新，可刪除；只有具備 claude-artifacts MCP 工具的 Claude Code 能操作它。

## 已知問題

1. 「未經授權之異常存取」「未經授權讀取」「資料遭外流」不在個資外洩的 regex 內（2026-12-07 實測約 10 餘筆歸在委外供應鏈或直接攻擊，多為順立／葡眾相關與一零四的履歷外洩、五福的資料外流）。放寬會改變分布，使用者尚未同意。
2. 部分委外事件的說明沒有點名廠商，無法連到廠商節點（2026-12-07 補進歷史資料前有 7 則：飛宏的網站代管廠商、永擎的外包廠商帳密外流，以及騰勢與中天／王品／瓦城的「廠商通知」；補進後另有智擎的官網代管廠商遭 DDoS、華碩與外部廠商共同開發原始碼，兩則確為委外事件，只是沒寫廠商名）。這類本來就抽不到（沒寫名稱）；資料更新後仍應不定期重跑 `--report`，看〈有廠商字樣但沒抽到〉有沒有寫得明確的名稱。
3. 分類是單一標籤，同一事件含多種性質時只顯示優先序最高者。
4. 委外供應鏈的關鍵字（`委外|廠商|供應商|合作夥伴`）太寬，有兩筆已知誤判，**使用者 2026-12-07 決定不修**：盛群 2024-12-18（「委外資安公司」是通報與處理方，不是肇事方）、萬潤 2025-05-18（「廠商資料」只是名詞），兩者實際應為直接攻擊。`--report` 會把它們列在「沒點名已知廠商」裡，不必再當新問題查。同類的盟立 2020-06-07（「與客戶及供應商資訊系統連結改採離線」是應變措施）經使用者判斷應為直接攻擊，已用 `VENDOR_HELPER` 的「供應商系統…離線／隔離」修掉；盛群、萬潤仍不修。若日後要修：在 `VENDOR_HELPER` 加處理方的寫法並處理名詞用法，驗證方式同「入侵」那次（合成句＋全表重算只動到目標列）。
5. 收錄關鍵詞沒有的寫法會漏收，而且無從事後發現：CSV 只存收錄的列，沒收的當天資料不留。2026-12-07 才補上「遭駭」（宏碁 2021-10-19 的說明只寫「遭駭」，沒有駭客／攻擊等收錄詞，原本是靠否定句「未外洩」裡的「外洩」才碰巧被收進來；否定修好後若沒補這個詞，這筆真實事件會被當成不收錄）。改收錄規則後，已抓過的歷史區間要用 `--from/--to` 重掃才會補回新規則能收的列。
6. **GitHub Actions 的排程（`schedule`）在 repo 建立後頭幾天（2026-12-06～08）完全沒觸發，2026-12-09 起自行恢復，但觸發時間與 cron 設定對不上，成因都未證實**。2026-12-07～08 的測試（`0 14 * * *`、UTC 16:00、17:52、18:13、`*/5 * * * *` 探針、Disable → Enable）全都沒跑，`event=schedule` 是 0 筆；12/09 起每天有一筆（`gh run list --workflow update.yml --event schedule`），時間落在 UTC 00:34～07:00，而當時設定是 UTC 14:00，既不是準時也不是「晚幾分鐘」。2026-12-15 起設定改為每 6 小時（`0 2,8,14,20 * * *`），**改後的實際觸發頻率與時間未實測**；一天是否真的跑 4 次，看 `event=schedule` 的 run 數。排程再次停擺的處理：手動 `gh workflow run update.yml --ref main`，資料更新到哪天看 state 的 `htmlLastComplete`；日常增量每次至少重掃 3 天，漏跑幾天仍補得回來。要追成因就聯絡 GitHub Support，或改由外部定時器呼叫 `workflow_dispatch`。

## 維護本文件

- `AGENTS.md` 是專案指示的唯一來源。目前**沒有** `CLAUDE.md`，Claude Code（v2.1.277 以上）會直接讀本檔。若日後要加 `CLAUDE.md`（給舊版或 Claude 專屬指示），第一行放 `@AGENTS.md` import、不要重複本檔內容；注意只要存在 `CLAUDE.md` 或 `CLAUDE.local.md`，Claude Code 預設就不再單獨讀 `AGENTS.md`。
- 行為、指令、規則、資料格式或部署有變，就在同一次修改內更新對應章節，並在 `docs/CHANGELOG.md` 最上方加一行。已解決的已知問題從這裡刪除、記入 CHANGELOG。
- 保持精簡：能從程式碼讀出來的不寫，只寫「不知道會改錯」的事；篇幅變長就把細節移到 `docs/`。不要把筆數、日期範圍寫成現況（要就用指令查）；沒實測過的事明確標「未實測」。
