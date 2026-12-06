/**
 * 共用小工具：記錄與進度列、等待、日期。
 * 日期一律取本機時區；在 UTC 環境（如 GitHub runner）必須設 TZ=Asia/Taipei。
 */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let progressVisible = false;
export const log = (...a) => {
  if (progressVisible && process.stderr.isTTY) {
    process.stderr.write("\r\x1b[2K");
    progressVisible = false;
  }
  console.error(new Date().toISOString(), ...a);
};
export const showProgress = (current, total, date) => {
  if (!process.stderr.isTTY) return;
  const width = 24;
  const filled = Math.round(current / total * width);
  const bar = "#".repeat(filled) + "-".repeat(width - filled);
  const percent = Math.floor(current / total * 100);
  process.stderr.write(`\r\x1b[2K[${bar}] ${current}/${total} ${percent}% ${isoDate(date)}`);
  progressVisible = true;
};
export const clearProgress = () => {
  if (progressVisible && process.stderr.isTTY) process.stderr.write("\r\x1b[2K");
  progressVisible = false;
};
const pad = (n, w = 2) => String(n).padStart(w, "0");
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const toRoc = (d) => ({ y: String(d.getFullYear() - 1911), m: pad(d.getMonth() + 1), d: pad(d.getDate()) });
