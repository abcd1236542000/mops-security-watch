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
 *   3. 依「日期+時間+代號」合併去重；同一則若 API 有說明全文就補上
 *
 * 用法：
 *   node main.mjs                  # 日常執行（首次自動回補 180 天）
 *   node main.mjs --backfill 365   # 強制回補 365 天（會連已有的日子一起重掃）
 *   node main.mjs --from 2025-12-06 --to 2026-06-08 --no-api
 *                                  # 只掃指定區間（含頭尾）；--to 省略則到今天，不能和 --backfill 併用
 *   node main.mjs --rescan 7       # HTML 重掃 7 天（建議每週跑一次）
 *   node main.mjs --no-api | --no-html
 *   node main.mjs --reclassify --no-api --no-html   # 分類規則改過後，重算既有資料的分類（不連網）
 *                                  # 並列出「不再符合收錄條件」的列；加 --prune 才會真的刪除
 *   node main.mjs --out events.csv --state state.json
 */
import { readFile, writeFile, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

// ---------- 設定 ----------------------------------------------------------
const TWSE_URL = process.env.TWSE_URL ?? "https://openapi.twse.com.tw/v1/opendata/t187ap04_L";
// ⚠ 上櫃端點名稱未經實測，打不到時請到 https://www.tpex.org.tw/openapi/ 找「上櫃公司每日重大訊息」
const TPEX_URL = process.env.TPEX_URL ?? "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O";
const MOPS_URL = "https://mopsov.twse.com.tw/mops/web/ajax_t05st02";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

// 「資安」二字常跨詞誤中：增資安傑特、合資安排（前一字與「資」組成財務詞），所以排除這些前綴
const INCLUDE = /(?<![增合投融出獨募減註])資安|資通安全|資訊安全|網路攻擊|網路安全|駭客|勒索|入侵|DDoS|惡意程式|惡意軟體|未經?授權存取|個資|資料外洩|外洩/i;
// 公司名稱裡的「資訊安全／資安」不是事件（例：博斯資訊安全股份有限公司）；比對主旨前先剔除
const NAME_NOISE = /(?:資訊安全|資通安全|資安)[^\s，。；、,;]{0,8}?(?:股份)?有限公司/g;
// 否定句不是事件：「沒有個資…外洩等情事發生」「未發現外洩」「未發生重大資安事件」「個資等無重大影響」。
// 判斷方式：關鍵詞所在子句裡、它前面 NEG_WINDOW 字內有否定詞，就不算命中（見 hasPositive）。
// 「排除」只算「已排除…可能」；「未能完全排除／無法排除」是不確定，不算否定。
// 不當作否定的：「未經／未授權」（正向的事件詞）、「無法」（不確定，不是否認）、「無預警」「無線」「無人」、「未知／未明／未能」。
const NEG_CUE = /沒有|並?無(?!法|預警|線|人)|尚無(?!法)|(?:尚|並)?未(?:曾|有|發生|遭|發現|見|涉及|造成|影響)|不會|不致|否認|無涉|不涉及|不存在|(?<!未能完全|無法|未能)排除/;
// 「不含A、B或C之個人資料」是列舉，否定範圍涵蓋整個子句，不受 NEG_WINDOW 限制
const NEG_LIST = /不含|不包[含括]/;
const NEG_WINDOW = 20;
const CLAUSE_BREAK = /[，。；,;：:]/;
// 廠商只是被要求協助處理（「系統廠商協助處理」「會同廠商調查」「要求廠商清查」「通知廠商啟動防護」「與外部廠商展開調查」「委外資安公司協助」），
// 不代表事件出在廠商；判斷委外供應鏈前先剔除。
const VENDOR_HELPER = /(?:協助|會同|配合|聯繫|聯合|委請|要求|通知|與(?:外部|第三方|專業))[^，。；,;]{0,8}?(?:廠商|業者|供應商)|(?:委外|廠商|業者|供應商)[^，。；,;]{0,14}?(?:協助|配合|共同)/g;
const EXCLUDE = /(資安|資訊安全|資通安全)(長|主管|專責|委員)|異動|委員會|設置|任命|聘任|發言人/;
// 主旨沒關鍵字時，改看「說明」全文是否含事件型強詞。不限條款：
// 稽核 181 天資料發現資安事件分散在第 26／21／53／44／51／9 款，只認第 26 款會漏掉
// （例：91APP 記者會新聞稿、LINE Pay／湧盛的「澄清媒體報導」）。
// 刻意不含單獨的「病毒」（生技新藥）與制式用語「資訊安全」（年報、人事公告常見）。
const STRONG_BODY = /駭客|被駭|勒索|暗網|網路攻擊|遭受?(到)?(網路|駭客)?攻擊|受(到)?攻擊|遭(到)?入侵|入侵|DDoS|惡意程式|惡意軟體|電腦病毒|加密攻擊|(資安|資通安全|資訊安全|網路安全)事件|資料外洩|個資外洩|外洩|未經?授權(存取|登入|擷取)|非法(擷取|存取|入侵)|遭竊取/i;
// 分類為單一標籤，「先符合者勝出」，所以順序就是優先序：
// 個資外洩描述「結果」（資料外洩了），優先於描述「原因」的委外供應鏈；廠商造成的外洩仍歸個資外洩，
// 廠商關係另由 build_graph.mjs 的圖譜（委外廠商虛線）呈現。
const CATEGORIES = [
  ["個資外洩", /個資|個人資料|外洩|洩漏|洩露|未經?授權(?:之)?(?:存取|登入|擷取|取得)|非法(?:存取|擷取|取得)|遭(?:竊取|擷取)/],
  ["委外供應鏈", /委外|廠商|91APP|供應商|合作夥伴/i],
  ["直接攻擊", /駭客|勒索|網路攻擊|入侵|DDoS|惡意軟體|惡意程式|資安事件|資通安全事件|資訊安全事件|網路安全事件/i],
];
const FOLLOW_UP = /後續|補充|更正|修正|進度/;

const FIELDS = ["發言日期", "發言時間", "公司代號", "公司名稱", "分類", "後續說明", "符合條款", "來源", "主旨", "說明", "連結"];
const REQUEST_GAP_MS = +(process.env.GAP_MS ?? 3000);
const RETRY_MS = +(process.env.RETRY_MS ?? 5000);
const FIRST_RUN_DAYS = 180;

// ---------- 小工具 --------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let progressVisible = false;
const log = (...a) => {
  if (progressVisible && process.stderr.isTTY) {
    process.stderr.write("\r\x1b[2K");
    progressVisible = false;
  }
  console.error(new Date().toISOString(), ...a);
};
const showProgress = (current, total, date) => {
  if (!process.stderr.isTTY) return;
  const width = 24;
  const filled = Math.round(current / total * width);
  const bar = "#".repeat(filled) + "-".repeat(width - filled);
  const percent = Math.floor(current / total * 100);
  process.stderr.write(`\r\x1b[2K[${bar}] ${current}/${total} ${percent}% ${isoDate(date)}`);
  progressVisible = true;
};
const clearProgress = () => {
  if (progressVisible && process.stderr.isTTY) process.stderr.write("\r\x1b[2K");
  progressVisible = false;
};
const pad = (n, w = 2) => String(n).padStart(w, "0");
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const toRoc = (d) => ({ y: String(d.getFullYear() - 1911), m: pad(d.getMonth() + 1), d: pad(d.getDate()) });

/** "1151205" / "115/12/05" -> "115/12/05" */
export function normDate(s) {
  s = String(s ?? "").trim();
  const m = s.match(/^(\d{2,3})\/?(\d{2})\/?(\d{2})$/);
  return m ? `${m[1]}/${m[2]}/${m[3]}` : s;
}
/** "94432" / "094432" / "09:44:32" -> "09:44:32" */
export function normTime(s) {
  s = String(s ?? "").trim().replace(/:/g, "");
  return /^\d{5,6}$/.test(s) ? s.padStart(6, "0").replace(/(\d\d)(\d\d)(\d\d)/, "$1:$2:$3") : s;
}
const clean = (s) => String(s ?? "").replace(/\s+/g, "");
const keyOf = (r) => `${r.發言日期}|${r.發言時間}|${r.公司代號}`;

/** 取物件欄位：容忍 key 前後空白（TWSE 的「主旨 」後面有空白）與多種命名 */
function pick(obj, ...names) {
  const map = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.trim(), v]));
  for (const n of names) if (map[n] != null && map[n] !== "") return String(map[n]).trim();
  return "";
}

const globalCache = new Map();
const globalOf = (re) => { // matchAll 需要 g 旗標；每個 regex 只編一次
  if (!globalCache.has(re)) globalCache.set(re, new RegExp(re.source, re.flags.replace("g", "") + "g"));
  return globalCache.get(re);
};

/** text 裡是否有「沒被否定」的 re 命中。text 須已去除空白。 */
function hasPositive(text, re) {
  for (const m of text.matchAll(globalOf(re))) {
    let s = m.index; // 子句起點：往前找到標點為止
    while (s > 0 && !CLAUSE_BREAK.test(text[s - 1])) s--;
    if (NEG_CUE.test(text.slice(Math.max(s, m.index - NEG_WINDOW), m.index)) || NEG_LIST.test(text.slice(s, m.index))) continue;
    // 關鍵詞在前、否定在後：「…、個資等無重大影響」（只對個資類關鍵詞，免得誤殺「資安事件無重大影響」）
    if (/^(?:個資|個人資料)$/.test(m[0]) && /^[^，。；,;：:]{0,4}無[^，。；,;：:]{0,6}影響/.test(text.slice(m.index + m[0].length))) continue;
    return true;
  }
  return false;
}

export function classify({ 主旨, 說明 = "" }) {
  if (EXCLUDE.test(主旨)) return null;
  // MOPS 的說明在固定寬度處硬換行，常把詞切開（「系統廠\n商」），所以先去除所有空白再比對
  const body = 說明.replace(/\s+/g, "");
  const hit = INCLUDE.test(主旨.replace(NAME_NOISE, "")) || hasPositive(body, STRONG_BODY);
  if (!hit) return null;
  const text = 主旨 + body.slice(0, 300);
  for (const [name, re] of CATEGORIES) {
    if (hasPositive(name === "委外供應鏈" ? text.replace(VENDOR_HELPER, "") : text, re)) return name;
  }
  return "其他"; // 與資安有關但不是事件（例：資安檢測說明）；圖譜刻意不顯示
}

async function fetchWithRetry(url, opts = {}, { retries = 4, label = url } = {}) {
  for (let i = 1; i <= retries; i++) {
    try {
      const res = await fetch(url, { ...opts, headers: { "User-Agent": UA, ...opts.headers }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // MOPS 有時回 big5，依 content-type 解碼
      const charset = /charset=([\w-]+)/i.exec(res.headers.get("content-type") ?? "")?.[1] ?? "utf-8";
      const text = new TextDecoder(charset).decode(await res.arrayBuffer());
      if (/查詢過於頻繁|太頻繁|Overrun/i.test(text)) throw new Error("被限流");
      return text;
    } catch (e) {
      const wait = RETRY_MS * i;
      log(`[warn] ${label} 第 ${i} 次失敗：${e.message}${i < retries ? `，${wait / 1000}s 後重試` : ""}`);
      if (i < retries) await sleep(wait);
    }
  }
  return null;
}

// ---------- 來源 A：OpenAPI ----------------------------------------------
export function normalizeApiRecord(x, source) {
  return {
    發言日期: normDate(pick(x, "發言日期", "SpeechDate", "Date")),
    發言時間: normTime(pick(x, "發言時間", "SpeechTime", "Time")),
    公司代號: pick(x, "公司代號", "SecuritiesCompanyCode", "CompanyCode", "Code"),
    公司名稱: pick(x, "公司名稱", "CompanyName", "CompanyAbbreviation", "Name"),
    主旨: clean(pick(x, "主旨", "Subject")),
    符合條款: pick(x, "符合條款", "SubjectClause", "Clause"),
    說明: pick(x, "說明", "Description"),
    來源: source,
  };
}

async function fetchApi(url, source) {
  const text = await fetchWithRetry(url, {}, { retries: 3, label: source });
  if (text == null) return { ok: false, rows: [] };
  try {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error("回傳不是陣列");
    return { ok: true, rows: data.map((x) => normalizeApiRecord(x, source)) };
  } catch (e) {
    log(`[warn] ${source} 解析失敗：${e.message}`);
    return { ok: false, rows: [] };
  }
}

// ---------- 來源 B：MOPS HTML --------------------------------------------
const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeEntities = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e.toLowerCase()] ?? m);
const decode = (s) => decodeEntities(s
  .replace(/<br\s*\/?>/gi, " ")
  .replace(/<[^>]+>/g, ""))
  .replace(/\s+/g, " ").trim();

/**
 * 列表每列的「詳細資料」表單帶有隱藏欄位 h{i}0 ~ h{i}8（i 為列序），說明全文就在裡面：
 *   0 公司名稱 1 公司代號 2 發言日期 3 發言時間 4 主旨 5 公司類別 6 條款號 7 事實發生日 8 說明
 * 取最後一碼當索引，所以不必知道列序 i。
 */
function parseHiddenFields(tr) {
  const h = {};
  let i = "";
  for (const [, name, val] of tr.matchAll(/<input type='hidden' name='h(\d+)' value='([\s\S]*?)'(?=>\s*<input)/g)) {
    h[name.slice(-1)] = decodeEntities(val);
    i = name.slice(0, -1); // 列序，例如 h940 → "94"
  }
  return { h, i };
}

/**
 * 組出該則「詳細資料」的網址。伺服器是用這些 key 重新查詢（不必附說明全文），所以 GET 即可開啟。
 * 欄位與表單按鈕送出的完全一致（含原始換行），避免查不到。
 */
function detailUrl(tr, i, h, coId) {
  if (!i || h[0] == null) return "";
  const typek = /TYPEK\.value="(\w*)"/.exec(tr)?.[1] ?? "";
  const q = new URLSearchParams({ off: 1, step: 1, firstin: 1, TYPEK: typek, newstuff: "", co_id: coId, pgname: "t05st02", i });
  for (let k = 0; k <= 7; k++) q.set(`h${i}${k}`, h[k] ?? "");
  return `${MOPS_URL}?${q}`;
}

/** 抓出「發言日期 | 發言時間 | 代號 | 名稱 | 主旨」的列，並從隱藏欄位補上「符合條款」與「說明」全文 */
export function parseMopsHtml(html) {
  const rows = [];
  for (const [, tr] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => decode(m[1]));
    if (cells.length >= 5 && /^\d{2,3}\/\d{2}\/\d{2}$/.test(cells[0])) {
      const { h, i } = parseHiddenFields(tr);
      rows.push({
        發言日期: cells[0], 發言時間: normTime(cells[1]), 公司代號: cells[2], 公司名稱: cells[3],
        主旨: clean(cells[4]),
        符合條款: /^\d+$/.test(h[6] ?? "") ? `第${h[6]}款` : "", // 與 OpenAPI 的格式一致（例：第51款）
        說明: (h[8] ?? "").replace(/\r\n?/g, "\n").trim(),
        來源: "MOPS-HTML",
        連結: detailUrl(tr, i, h, cells[2]),
      });
    }
  }
  return rows;
}

async function fetchMopsDay(d) {
  const { y, m, d: dd } = toRoc(d);
  const body = new URLSearchParams({ encodeURIComponent: 1, step: 1, step00: 0, firstin: 1, off: 1, TYPEK: "all", year: y, month: m, day: dd });
  const html = await fetchWithRetry(MOPS_URL, {
    method: "POST", body,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: "https://mopsov.twse.com.tw/mops/web/t05st02" },
  }, { label: `MOPS ${isoDate(d)}` });
  if (html == null) return null;
  if (!isMopsListPage(html)) {
    // 被擋 IP、維護、改版時，MOPS 可能回 HTTP 200 的錯誤頁；不攔的話會被當成「當天沒有重訊」，進度游標就越過那天，資料悄悄漏掉
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, " ").replace(/\s+/g, " ").trim();
    log(`[warn] MOPS ${isoDate(d)} 回應不像重訊列表，視為失敗：${text.slice(0, 120)}`);
    return null;
  }
  return parseMopsHtml(html);
}

/** 正常的列表頁一定有「發言日期」表頭——連週日也有（每頁含前一日 17:30 以後的訊息），所以不是靠「有幾列」判斷 */
export const isMopsListPage = (html) => /發言日期/.test(html);

// ---------- CSV -----------------------------------------------------------
const csvCell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return head ? body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))) : [];
}

async function saveCsv(path, rows) {
  rows.sort((a, b) => (a.發言日期 + a.發言時間).localeCompare(b.發言日期 + b.發言時間));
  // ﻿：Excel 開 UTF-8 CSV 不亂碼
  const text = "﻿" + [FIELDS.join(","), ...rows.map((r) => FIELDS.map((f) => csvCell(r[f])).join(","))].join("\r\n") + "\r\n";
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, "utf8");
  await rename(tmp, path); // 原子替換
}

// ---------- 主流程 --------------------------------------------------------
async function main() {
  const { values: o } = parseArgs({
    options: {
      out: { type: "string", default: "mops_security_events.csv" },
      state: { type: "string", default: "mops_security_state.json" },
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

  /** upsert：新的就加；舊的若缺「說明／條款」就用 API 的補上 */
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

  log(`[info] 新增 ${added.length} 則，累計 ${store.size} 則 → ${o.out}`);
  for (const r of added) console.log(`[新] ${r.發言日期} ${r.發言時間} ${r.公司代號} ${r.公司名稱}（${r.分類}）${r.主旨}`);
  if (problems.length) { log(`[error] ${problems.join("；")}`); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { log("[fatal]", e); process.exit(2); });
}