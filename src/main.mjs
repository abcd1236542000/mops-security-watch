#!/usr/bin/env node
/**
 * 公開資訊觀測站（MOPS）資安事件重訊追蹤器 — 混合模式，零依賴（Node 18+）
 *
 * 資料來源：
 *   A. 官方 OpenAPI（JSON，只有最新一天，含「說明」全文與「符合條款」）
 *      - 上市：openapi.twse.com.tw  t187ap04_L
 *      - 上櫃：tpex.org.tw          （端點可用環境變數 TPEX_URL 覆寫）
 *   B. MOPS HTML 接口 ajax_t05st02（可查任意日期，含興櫃／公發；
 *      說明全文與條款藏在每列「詳細資料」表單的隱藏欄位 h{i}0~h{i}8）
 *
 * 每次執行：
 *   1. 打 OpenAPI 拿今天的完整資料
 *   2. 用 HTML 重掃最近 N 天，補 API 漏掉的（漏跑、API 掛掉、延遲上架）
 *      第一次執行或中斷很久時，會自動從上次完成處補起
 *   3. 依「日期+時間+代號」合併去重；同一則的既有列若缺說明，用後到者的補上
 *
 * 用法：
 *   node src/main.mjs                  # 日常執行（首次自動回補 180 天）
 *   node src/main.mjs --backfill 365   # 強制回補 365 天（會連已有的日子一起重掃）
 *   node src/main.mjs --from 2025-12-06 --to 2026-06-08 --no-api
 *                                  # 只掃指定區間（含頭尾）；--to 省略則到今天，不能和 --backfill 併用
 *   node src/main.mjs --rescan 7       # HTML 重掃 7 天（建議每週跑一次）
 *   node src/main.mjs --no-api | --no-html
 *   node src/main.mjs --reclassify --no-api --no-html   # 分類規則改過後，重算既有資料的分類（不連網）
 *                                  # 並列出「不再符合收錄條件」的列；加 --prune 才會真的刪除
 *   node src/main.mjs --out events.csv --state state.json
 */
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { classify, FOLLOW_UP } from "./classify.mjs";
import { parseCsv, saveCsv, keyOf } from "./csv.mjs";
import { TWSE_URL, TPEX_URL, fetchApi, fetchMopsDay } from "./sources.mjs";
import { log, sleep, showProgress, clearProgress, isoDate, addDays } from "./util.mjs";
import { CSV_PATH, STATE_PATH } from "./paths.mjs";

const REQUEST_GAP_MS = +(process.env.GAP_MS ?? 3000);
const FIRST_RUN_DAYS = 180;

// ---------- 主流程 --------------------------------------------------------
async function main() {
  const { values: o } = parseArgs({
    options: {
      out: { type: "string", default: CSV_PATH },
      state: { type: "string", default: STATE_PATH },
      backfill: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      rescan: { type: "string", default: "3" },
      "no-api": { type: "boolean", default: false },
      "no-html": { type: "boolean", default: false },
      reclassify: { type: "boolean", default: false },
      prune: { type: "boolean", default: false },
    },
  });

  // --from / --to：只掃指定日期區間（含頭尾），用來補更早的資料，不必重掃已有的日子
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const die = (msg) => { log(`[error] ${msg}`); process.exit(2); };
  const parseDay = (s, opt) => {
    const m = String(s).match(/^(\d{4})-?(\d{2})-?(\d{2})$/);
    const d = m && new Date(+m[1], +m[2] - 1, +m[3]);
    if (!d || isoDate(d) !== `${m[1]}-${m[2]}-${m[3]}`) die(`--${opt} 需為有效日期，格式 YYYY-MM-DD（例：2025-12-06），收到「${s}」`);
    return d;
  };
  if (o.prune && !o.reclassify) die("--prune 需搭配 --reclassify");
  let rangeFrom = null, rangeTo = null;
  if (o.from || o.to) {
    if (o.backfill) die("--from／--to 不能和 --backfill 一起用");
    if (!o.from) die("--to 要搭配 --from 使用");
    rangeFrom = parseDay(o.from, "from");
    rangeTo = o.to ? parseDay(o.to, "to") : today;
    if (rangeTo > today) die(`--to 不能晚於今天（${isoDate(today)}）`);
    if (rangeFrom > rangeTo) die(`--from（${isoDate(rangeFrom)}）不能晚於 --to（${isoDate(rangeTo)}）`);
  }

  const state = existsSync(o.state) ? JSON.parse(await readFile(o.state, "utf8")) : {};
  const existing = existsSync(o.out) ? parseCsv(await readFile(o.out, "utf8")) : [];
  const store = new Map(existing.map((r) => [keyOf(r), r]));
  const added = [];
  const problems = [];

  // --reclassify：分類規則改過之後，用已存的主旨＋說明重算既有列的分類（可搭配 --no-api --no-html，不連網）
  if (o.reclassify) {
    const moved = {}, dropped = [];
    for (const r of store.values()) {
      const cat = classify(r);
      if (!cat) { dropped.push(r); continue; } // 缺說明的列當初只可能靠主旨收錄，所以同樣依主旨重新判斷
      if (cat !== r.分類) { const k = `${r.分類}→${cat}`; moved[k] = (moved[k] ?? 0) + 1; r.分類 = cat; }
    }
    log(`[info] 重算分類：${Object.values(moved).reduce((a, b) => a + b, 0)} 筆有變動`, moved);
    if (dropped.length) {
      log(`[warn] ${dropped.length} 筆不再符合收錄條件${o.prune ? "，已刪除" : "（加 --prune 才會刪除）"}：`);
      for (const r of dropped) log(`  ${r.發言日期} ${r.公司名稱}｜${r.主旨.slice(0, 40)}`);
      if (o.prune) for (const r of dropped) store.delete(keyOf(r));
    }
  }

  /** upsert：新的就加；舊的若缺說明，才用後到者的「說明／條款」補上並合併來源；缺連結則補連結 */
  const ingest = (row) => {
    const cat = classify(row);
    if (!cat) return;
    const k = keyOf(row);
    const old = store.get(k);
    if (old) {
      if (!old.說明 && row.說明) {
        const sources = new Set(`${old.來源}+${row.來源}`.split("+"));
        Object.assign(old, { 說明: row.說明, 符合條款: row.符合條款, 來源: [...sources].join("+") });
      }
      if (!old.連結 && row.連結) old.連結 = row.連結; // API 來源的沒有連結，之後 HTML 重掃時補上
      return;
    }
    const rec = { ...row, 分類: cat, 後續說明: FOLLOW_UP.test(row.主旨) ? "Y" : "" };
    store.set(k, rec);
    added.push(rec);
  };

  // A. OpenAPI
  if (!o["no-api"]) {
    for (const [url, src] of [[TWSE_URL, "TWSE-API"], [TPEX_URL, "TPEx-API"]]) {
      const { ok, rows } = await fetchApi(url, src);
      if (!ok) problems.push(`${src} 失敗`);
      else log(`[info] ${src} 取得 ${rows.length} 則`);
      rows.forEach(ingest);
    }
  }

  // B. MOPS HTML 重掃／回補
  let lastComplete = state.htmlLastComplete ? new Date(`${state.htmlLastComplete}T00:00:00`) : null;
  if (!o["no-html"]) {
    let start, end = today;
    if (rangeFrom) { start = rangeFrom; end = rangeTo; } // 指定區間：不套用 --rescan，掃的就是你指定的日子
    else {
      if (o.backfill) start = addDays(today, -Number(o.backfill));
      else if (!lastComplete) start = addDays(today, -FIRST_RUN_DAYS);
      else start = addDays(lastComplete, -1); // 從上次完成前一天接著補（跨日的 17:30 後訊息）
      const rescanStart = addDays(today, -(Number(o.rescan) - 1));
      if (rescanStart < start) start = rescanStart;
    }

    log(`[info] MOPS HTML 掃描 ${isoDate(start)} ~ ${isoDate(end)}`);
    const totalDays = Math.round((
      Date.UTC(end.getFullYear(), end.getMonth(), end.getDate())
      - Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())
    ) / 86_400_000) + 1;
    let firstFail = null;
    let current = 0;
    for (let d = start; d <= end; d = addDays(d, 1)) {
      showProgress(++current, totalDays, d);
      const rows = await fetchMopsDay(d);
      if (rows == null) { firstFail ??= d; problems.push(`MOPS ${isoDate(d)} 失敗`); }
      else rows.forEach(ingest);
      await sleep(REQUEST_GAP_MS);
    }
    clearProgress();
    // 進度只推進到第一個失敗日的前一天；當天資料可能還沒齊，所以最多記到昨天（指定區間則最多記到區間尾）
    const lastDay = end < today ? end : addDays(today, -1);
    const ok = firstFail ? addDays(firstFail, -1) : lastDay;
    if (!lastComplete || ok > lastComplete) lastComplete = ok;
  }

  await saveCsv(o.out, [...store.values()]);
  await writeFile(o.state, JSON.stringify({
    ...state,
    htmlLastComplete: lastComplete ? isoDate(lastComplete) : null,
    lastRun: new Date().toISOString(),
    problems,
  }, null, 2));

  log(`[info] 新增 ${added.length} 則，累計 ${store.size} 則 → ${relative(process.cwd(), o.out) || o.out}`);
  for (const r of added) console.log(`[新] ${r.發言日期} ${r.發言時間} ${r.公司代號} ${r.公司名稱}（${r.分類}）${r.主旨}`);
  if (problems.length) { log(`[error] ${problems.join("；")}`); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { log("[fatal]", e); process.exit(2); });
}
