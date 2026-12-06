# 變更紀錄

最新在最上方。每次改動行為、指令、規則、資料格式或部署方式時加一行（日期、做了什麼、為什麼）。
文中的筆數是「當時」的數字，不代表現況。本檔不會被預設載入 coding agent 的上下文，需要查歷史時再讀。

- 2026-12-07　**修正兩項分類誤判**（資料 191 筆→185 筆）：(1) 收錄規則加三道防線——`資安` 前不可接「增／合／投／融／出／獨／募／減／註」（「增資安傑特」「合資安排」）、主旨先剔除公司名稱裡的「資訊安全…有限公司」、說明先剔除「未發生…」否定句（ESG 的「未發生重大資安事件」）；(2) 委外供應鏈先剔除「廠商只是協助／會同／配合／要求」的寫法。新增 `--prune`（須搭配 `--reclassify`）刪除不再符合收錄條件的列；刪除前會列出清單。結果：刪除 6 筆誤判列（博士旺、朋程×2、緯致、美德醫療×2），五福、威旭、毛寶由委外供應鏈改為直接攻擊；分布變為直接攻擊 65／個資外洩 100／委外供應鏈 19／其他 1。唯一留下的 `其他` 是智生活的資安檢測說明，屬有意保留。實測中發現 MOPS 說明會在換行處插入空白（「系統維 運廠商」），第一版 regex 因排除空白字元而漏掉毛寶，已修正。分類階段的否定句與斷行空白經量化對現有資料無影響，故未處理。
- 2026-12-07　workflow 的 actions 升到原生 Node 24 的版本（checkout v4→v7、setup-node v4→v7、upload-pages-artifact v3→v5、deploy-pages v4→v5），消除「Node.js 20 is deprecated」警告。已逐一核對各版發行說明，對本專案沒有破壞性影響：setup-node 的自動快取只在有 `package.json` 的 `packageManager` 欄位時啟用（本專案沒有）、upload-pages-artifact 自 v4 起排除隱藏檔（`_site` 只有 `index.html`）。升級前舊版也能跑，因為 GitHub 已強制改用 Node 24 執行。
- 2026-12-07　**決定（不改）**：評估過把圖譜資料拆成外部 `graph.json`、讓固定的 HTML 以 `fetch` 讀取，結論是現階段效益不大，暫不做。理由：repo 不會變肥（`graph.html` 本來就不進 repo、只經 Pages 發布）；資料 gzip 後僅約 72KB，載入不慢；目前沒有其他程式要讀圖譜 JSON；原始資料已可由 `https://raw.githubusercontent.com/abcd1236542000/mops-security-watch/main/mops_security_events.csv` 取得（帶 CORS、每天隨 Actions 更新）。重新評估的條件：資料量大到首屏變慢（JSON 約 1～2MB 以上）、有程式需要讀圖譜 JSON、或想改成「從分支發布」。若要做，建議混合式：repo 不提交 JSON，Actions 只在 `_site` 產出 `index.html`＋`data/graph.json`，`build_graph.mjs` 加 `--external`、預設仍輸出內嵌版以相容本機雙擊開啟；樣板要處理版本錯位（資料帶版本欄位、`fetch` 用 `no-cache`）與載入／失敗畫面。
- 2026-12-07　一年資料補齊後跑 `build_graph.mjs --report`：子公司抽取沒有新錯誤；新增廠商 `統一資訊`（葡眾企業事件，`VENDORS` 現有 5 家）。同時發現「廠商」兩字會把「廠商只是協助處理」的事件誤歸為委外供應鏈，記為已知問題 5。
- 2026-12-07　第一次在 GitHub Actions 實跑成功：MOPS 未擋 GitHub 的 IP（首次請求逾時一次、重試成功），機器人提交狀態檔，Pages 發布圖譜。
- 2026-12-07　專案指示改以 `AGENTS.md` 為唯一來源（其他 coding agent 也讀得到）；`CLAUDE.md` 先縮成 `@AGENTS.md` import 入口，之後由使用者刪除（Claude Code 直接讀 `AGENTS.md`）。標頭改為通用寫法，並把 Claude 專屬的說法（dataviz skill、artifact 工具）改成通用或標明僅 Claude Code 適用。
- 2026-12-06　重構 `CLAUDE.md`：守則集中置頂、移除與 README／workflow 重複的細節、迭代紀錄移到本檔。
- 2026-12-06　決定：GitHub 公開 repo＋Pages；不附 LICENSE（保留所有權利）；`其他` 分類的 7 筆誤判先不處理，之後再修。
- 2026-12-06　新增 `isMopsListPage` 檢查：實測發現連週日的 MOPS 頁面也有資料，而 HTTP 200 的錯誤／封鎖頁原本會被當成「當天無重訊」而讓進度游標越過；現在沒有「發言日期」表頭就判失敗。
- 2026-12-06　準備 GitHub 部署：新增 `.github/workflows/update.yml`、`.gitignore`、`.gitattributes`、`README.md`。workflow 的 `run` 腳本已在暫存 git 倉庫完整演練（含提交、忽略規則、Pages 內容）；**尚未在 GitHub 上實跑**。
- 2026-12-06　建立 `CLAUDE.md`。
- 2026-12-06　使用者自行補回一年資料（CSV 範圍 114/12/08～115/12/06，191 筆）；發現 `其他` 分類的 7 筆誤判（`資安` 在「增資安傑特」「合資安排」跨詞命中、公司名含「資訊安全」），記為已知問題。
- 2026-12-06　新增 `--from/--to`，用來只補更早區間而不重掃已有日期。
- 2026-12-06　分類順序改為個資外洩＞委外供應鏈＞直接攻擊，放寬個資寫法，新增 `--reclassify`。130 筆時的分布由 72/40/18 變為直接攻擊 39／個資外洩 71／委外供應鏈 20。純廠商節點改沿用客戶事件的主要分類。
- 2026-12-06　建立知識圖譜（`build_graph.mjs`＋`graph.template.html`）並發布為 artifact。
- 2026-12-06　稽核 181 天資料後放寬收錄：改為「主旨命中 或 說明命中 `STRONG_BODY`」，不再限定第 26 款（原本會漏掉 91APP、LINE Pay 等事件）。
- 2026-12-06　新增 `說明`、`符合條款`、`連結` 欄位；說明全文來自 HTML 隱藏欄位 `h{i}8`，連結由隱藏欄位組成。
