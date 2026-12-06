/** 專案內各檔案的位置（以此檔為基準，所以從哪個目錄執行指令都一樣）。 */
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const CSV_PATH = join(ROOT, "data", "mops_security_events.csv");       // 資料（提交進 repo）
export const STATE_PATH = join(ROOT, "data", "mops_security_state.json");     // 抓取進度（提交進 repo）
export const TEMPLATE_PATH = join(ROOT, "web", "graph.template.html");        // 圖譜網頁樣板
export const GRAPH_PATH = join(ROOT, "_site", "index.html");                  // 產物：不提交，經 GitHub Pages 發布
