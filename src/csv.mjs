/**
 * CSV 讀寫與列的主鍵。格式：UTF-8 BOM + CRLF（Excel 可直接開啟）；寫入用 tmp + rename，不會留下寫一半的檔案。
 */
import { writeFile, rename } from "node:fs/promises";

const FIELDS = ["發言日期", "發言時間", "公司代號", "公司名稱", "分類", "後續說明", "符合條款", "來源", "主旨", "說明", "連結"];
/** 主鍵：發言日期|發言時間|公司代號 */
export const keyOf = (r) => `${r.發言日期}|${r.發言時間}|${r.公司代號}`;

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

export async function saveCsv(path, rows) {
  rows.sort((a, b) => (a.發言日期 + a.發言時間).localeCompare(b.發言日期 + b.發言時間));
  // ﻿：Excel 開 UTF-8 CSV 不亂碼
  const text = "﻿" + [FIELDS.join(","), ...rows.map((r) => FIELDS.map((f) => csvCell(r[f])).join(","))].join("\r\n") + "\r\n";
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, "utf8");
  await rename(tmp, path); // 原子替換
}
