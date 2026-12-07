/**
 * 資料來源：A. 官方 OpenAPI（TWSE／TPEx，只有最新一天）；B. MOPS HTML 接口 ajax_t05st02（可查任意日期，含興櫃／公發）。
 * 只負責「取得並整理成統一的列格式」，不做分類、不碰檔案。
 */
import { log, sleep, isoDate, toRoc } from "./util.mjs";

// ---------- 設定 ----------------------------------------------------------
export const TWSE_URL = process.env.TWSE_URL ?? "https://openapi.twse.com.tw/v1/opendata/t187ap04_L";
// ⚠ 上櫃端點名稱未經實測，打不到時請到 https://www.tpex.org.tw/openapi/ 找「上櫃公司每日重大訊息」
export const TPEX_URL = process.env.TPEX_URL ?? "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O";
const MOPS_URL = "https://mopsov.twse.com.tw/mops/web/ajax_t05st02";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const RETRY_MS = +(process.env.RETRY_MS ?? 5000);

// ---------- 小工具 --------------------------------------------------------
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

/** 取物件欄位：容忍 key 前後空白（TWSE 的「主旨 」後面有空白）與多種命名 */
function pick(obj, ...names) {
  const map = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.trim(), v]));
  for (const n of names) if (map[n] != null && map[n] !== "") return String(map[n]).trim();
  return "";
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

export async function fetchApi(url, source) {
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

export async function fetchMopsDay(d) {
  const { y, m, d: dd } = toRoc(d);
  const body = new URLSearchParams({ encodeURIComponent: 1, step: 1, step00: 0, firstin: 1, off: 1, TYPEK: "all", year: y, month: m, day: dd });
  const html = await fetchWithRetry(MOPS_URL, {
    method: "POST", body,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: "https://mopsov.twse.com.tw/mops/web/t05st02" },
  }, { label: `MOPS ${isoDate(d)}` });
  if (html == null) return null;
  if (!isMopsListPage(html) && isMopsNoData(html, d)) {
    log(`[info] MOPS ${isoDate(d)} 當天沒有任何重訊（MOPS 明確回覆查無資料）`);
    return [];
  }
  if (!isMopsListPage(html)) {
    // 被擋 IP、維護、改版時，MOPS 可能回 HTTP 200 的錯誤頁；不攔的話會被當成「當天沒有重訊」，進度游標就越過那天，資料悄悄漏掉
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, " ").replace(/\s+/g, " ").trim();
    log(`[warn] MOPS ${isoDate(d)} 回應不像重訊列表，視為失敗：${text.slice(0, 120)}`);
    return null;
  }
  return parseMopsHtml(html);
}

/** 正常的列表頁一定有「發言日期」表頭——週日通常也有（每頁含前一日 17:30 以後的訊息），所以不是靠「有幾列」判斷 */
export const isMopsListPage = (html) => /發言日期/.test(html);

/**
 * 當天（連同前一日 17:30 以後）真的一則重訊都沒有時，MOPS 不給空表格，而是回「查無112/05/21之重大訊息資料」
 * （實例：2023-05-21 週日，前一晚週六也沒有；隔天週一的頁面也不含任何 5/21 的訊息）。
 * 這是有效的「零則」，不是封鎖頁；但訊息裡的日期必須和請求的日期完全相符，免得把別的錯誤頁當成空。
 */
export function isMopsNoData(html, d) {
  const m = html.match(/查無\s*(\d{2,3})\s*\/\s*(\d{2})\s*\/\s*(\d{2})\s*之重大訊息資料/);
  const { y, m: mm, d: dd } = toRoc(d);
  return !!m && m[1] === y && m[2] === mm && m[3] === dd;
}
