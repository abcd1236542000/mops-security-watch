# MOPS 資安重大訊息追蹤與關係圖譜

追蹤公開資訊觀測站（MOPS）上市、上櫃、興櫃、公發公司的**資安重大訊息**，整理成 CSV，並產生互動式關係圖譜：哪間公司、它的子公司、以及共同使用的第三方廠商，發生過資安事件。

- 線上圖譜：`https://<你的帳號>.github.io/<repo 名稱>/`（部署後由 GitHub Pages 提供，每 6 小時自動更新）。有三種檢視：**時間分布**（預設；可左右拖曳、縮放的時間軸散布圖，看事件發生的時間與數量）、**圖譜**（誰和誰有關係）、**表格**
- 資料：[`data/mops_security_events.csv`](data/mops_security_events.csv)（UTF-8 含 BOM，可直接用 Excel 開啟）

> 資料取自公開資訊觀測站的公開重訊。事件分類與關係企業是由程式依重訊文字**自動判斷**，可能有誤或遺漏，請以重訊原文為準（CSV 的「連結」欄可直接開啟原文）。

## CSV 欄位

| 欄位 | 說明 |
|---|---|
| 發言日期／發言時間／公司代號／公司名稱 | 民國年日期，如 `115/12/06` |
| 分類 | `個資外洩`、`委外供應鏈`、`直接攻擊`（單一標籤，依序優先） |
| 後續說明 | 主旨含「後續／補充／更正」等字樣時為 `Y` |
| 符合條款 | 如 `第51款` |
| 來源 | `MOPS-HTML`、`TWSE-API`、`TPEx-API`；少數列以 `+` 相連（既有列缺說明，由另一來源補上） |
| 主旨／說明／連結 | 說明為全文；連結指向該則重訊在 MOPS 的詳細頁 |

## 本機使用

需要 Node 18 以上，沒有任何套件要安裝。

```bash
node src/main.mjs                  # 日常增量更新
node src/main.mjs --from 2025-12-06 --to 2026-06-09 --no-api   # 補指定區間
node src/main.mjs --backfill 365   # 從今天往前重掃 365 天
node src/build_graph.mjs           # CSV → _site/index.html（用瀏覽器直接開啟）
node src/build_graph.mjs --report  # 另外印出子公司／廠商抽取結果供人工檢查
node --test test/vendors.test.mjs  # 驗證廠商關係的抽取（不連網、不改檔）
```

每天之間隔 3 秒以避免對 MOPS 造成負擔，掃一年約 20 分鐘。**整輪結束才寫入 CSV，請勿中途中斷。**
更完整的設計說明與注意事項在 [`AGENTS.md`](AGENTS.md)。

## 專案結構

```text
data/   mops_security_events.csv、mops_security_state.json   資料與抓取進度
src/    抓取、分類、建置圖譜的程式（零依賴 Node，沒有要安裝的套件）
web/    graph.template.html                                    圖譜網頁樣板
_site/  index.html                                             建置產物（不提交，由 GitHub Pages 發布）
docs/   CHANGELOG.md                                           變更紀錄
```

## 部署到 GitHub（一次性設定）

1. 建立**公開** repo，把整個專案推上去。`data/mops_security_events.csv` 與 `data/mops_security_state.json` **都要一起推**（後者記錄抓到哪一天，沒有它第一次排程會從頭回補 180 天）。
2. 到 repo 的 **Settings → Pages**，**Source** 選 **GitHub Actions**。
3. 到 **Actions → update-data → Run workflow** 手動執行一次，確認 GitHub 上抓得到 MOPS（見下方「抓不到時」）。
4. 成功後，Pages 網址會顯示在該次執行的 `deploy` job；之後每 6 小時自動執行一次（台灣時間約 04:00、10:00、16:00、22:00）。（只想重新發布、不抓資料時，到 **Actions → deploy → Run workflow**。）
5. 若 `提交資料` 步驟出現 403，到 Settings → Actions → General → Workflow permissions，改選 **Read and write permissions**。

## 兩個 workflow：更新資料、發布

**[`update.yml`](.github/workflows/update.yml)（名稱 `update-data`）——更新資料**，每 6 小時排程＋可手動執行：

1. 執行 `node src/main.mjs`（從上次完成日的前一天接著補，並重掃最近 3 天）。
2. 有變動就 commit `data/mops_security_events.csv` 與 `data/mops_security_state.json`。
3. 呼叫 `deploy.yml` 發布。

**[`deploy.yml`](.github/workflows/deploy.yml)——重建圖譜並發布到 GitHub Pages**，**不抓資料**。`_site/index.html` 是產物，**不會**提交進 repo。觸發方式：

- 手動（Actions → deploy → Run workflow）：改了樣板或分類規則、想立刻上線時。
- push 到 `main` 且動到 `web/`、`src/`、`data/mops_security_events.csv`：本機改完 push 就自動上線。
- 被 `update.yml` 呼叫：每次抓完資料後。機器人（`GITHUB_TOKEN`）推的 commit 不會觸發 push 事件，所以排程更新靠 `update.yml` 直接呼叫，不能省。

若有日子抓取失敗，已抓到的資料仍會先提交，執行結果標示為失敗（你會收到通知信）；進度只推進到第一個失敗日的前一天，下次執行會自動補上。
手動執行時可填「起日／迄日」補指定區間，例如補一段歷史資料。

排程時間以 UTC 設定（`0 2,8,14,20 * * *`，即每 6 小時一次），GitHub 的排程可能延遲數分鐘到數十分鐘，這是正常的。每次都是增量（至少重掃最近 3 天），沒有新資料就不會產生 commit；`concurrency` 保證同時只會有一份在跑。

## 抓不到時

GitHub 的執行環境在海外，MOPS 可能限制或封鎖這類來源。徵兆是 `抓取重訊` 步驟出現大量 `[warn] MOPS … 失敗`，或 `回應不像重訊列表，視為失敗`。處理方式二選一：

- **在自己的電腦上跑**：到 Settings → Actions → Runners 新增 self-hosted runner，再把 workflow 的 `runs-on: ubuntu-latest` 改成 `self-hosted`。公開 repo 使用 self-hosted runner 有風險，請在 Settings → Actions → General 把 fork 的 workflow 設為需要核准；本 workflow 只由排程與手動觸發，不會被 fork 的 PR 觸發。
- **不用 Actions 抓資料**：改用 Windows 工作排程器在本機每天執行 `node src/main.mjs`，再 `git push`。`deploy.yml` 在 push 到 CSV 時會自動重建並發布，所以只要停用 `update-data`（Actions 頁面 → update-data → Disable workflow，或移除 `update.yml` 的 `schedule`）。

## 授權

保留所有權利（未附授權條款）。公開僅供檢視，未經同意不得重製、散布或再利用程式碼；資料的原始來源為公開資訊觀測站。
