/**
 * 廠商抽取的驗證（零依賴，用 Node 內建的 node:test；Node 18+）
 *
 *   node --test test/vendors.test.mjs
 *
 * 三層：
 *   1. 合成句：抽取規則的正例與負例（每條規則至少一正一反）
 *   2. 合併與對應：同一家的不同寫法併一起、不同家不能誤併、對應到上市櫃節點的界線
 *   3. 歷史實列與全表不變式：用 data/ 的真實重訊。黃金案例都選「已過去的事件」，新資料進來不會改變它們；
 *      不變式不依賴筆數，資料增加後仍成立。失敗時先看是規則壞了還是資料出現新寫法，不要直接改斷言。
 * 改 src/vendors.mjs 的規則時，要同時補合成句（誤抓補負例、漏抓補正例）。規範見 AGENTS.md〈廠商抽取〉。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCsv } from "../src/csv.mjs";
import { CSV_PATH } from "../src/paths.mjs";
import { extractVendors, buildVendorIndex } from "../src/vendors.mjs";
import { buildGraph } from "../src/build_graph.mjs";

const names = (desc, subject = "") => extractVendors(subject, desc).map((v) => v.name);

// ---------- 1. 合成句 -----------------------------------------------------
test("正例：寫得出廠商名的各種語法", () => {
  const cases = [
    ["委由＋全名＋（以下稱）＋提供", "本公司委由宏碁資訊服務股份有限公司（以下稱宏碁）提供「寬宏售票」之售票業務營運服務，疑有會員資料遭未經授權存取。", ["宏碁資訊服務"]],
    ["委由＋裸英數名＋提供", "本公司官方購物網站之訂單系統係委由91APP提供之服務，其資料庫遭自動化攻擊。", ["91APP"]],
    ["委外廠商＋裸英數名＋管理", "經確認委外廠商91APP管理之Qonline購物平台疑似遭第三方不當取得資料。", ["91APP"]],
    ["委外服務廠商＋裸英數名＋通知", "本公司線上平台委外服務廠商91APP通知其發生網路資安事件。", ["91APP"]],
    ["廠商＋引號全名", "本公司商用車微笑大使活動平台廠商「一起資訊有限公司」通知，該平台遭第三方利用系統漏洞取得臨時存取權限。", ["一起資訊"]],
    ["廠商＋括號全名", "接獲其電子發票委外服務廠商(PayNow立吉富線上金流股份有限公司)通知其系統遭到外部異常存取。", ["PayNow立吉富線上金流"]],
    ["廠商＋全名＋(以下簡稱)", "葡眾公司接獲委外服務廠商統一資訊股份有限公司(以下簡稱統一資)通知，發現會員資料有遭未經授權之異常存取。", ["統一資訊"]],
    ["MOPS 在固定寬度硬換行（詞被空白切開）", "本公司線上平台委外服務廠商 順立智慧股份\n有限公司通知，其系統遭攻擊。", ["順立智慧"]],
    ["產品別名：只寫產品名、沒寫公司名", "本公司接獲電子商城線上平台委外服務廠商通知其Commerce Cloud資料庫受到攻擊。", ["91APP"]],
  ];
  for (const [label, text, want] of cases) assert.deepEqual(names(text), want, label);
});

test("正例：英文名與別名要記下來（供合併用）", () => {
  const [v] = extractVendors("", "委外服務廠商「順立智慧股份有限公司(CYBERBIZ)」(下稱順立公司)以書面通知本公司。");
  assert.equal(v.name, "順立智慧");
  assert.deepEqual(v.latin, ["CYBERBIZ"]);
  assert.deepEqual(v.aliases, ["順立"]);
});

test("負例：協助處理方不是肇事廠商", () => {
  const cases = [
    ["委託資安處理公司", "目前已經委託國際級網路資訊安全處理公司協助解決，此事件後將持續提升網路安全。"],
    ["委託專業機構鑑識", "經委託外部專業機構進行數位鑑識調查，未能發現異常。"],
    ["委由資安團隊", "委由外部專業資安團隊協助事件調查，並於相關主機部署偵測及防護。"],
    ["盛群：委外資安公司通報", "公司接獲委外資安公司通報網站遭受駭客網路攻擊，資安部門立即處理。"],
    ["線索詞前是資安（外部資安廠商＋全名）", "已聘請外部資安廠商奇安信股份有限公司進行處理。"],
    ["專業資安廠商", "已由專業資安廠商協助進行系統復原、事件調查。"],
    ["名稱後面緊接協助", "本公司已委託鑑真數位有限公司協助調查事件原因。"],
    ["名稱後面提供鑑識", "委由某某科技股份有限公司提供鑑識服務，確認影響範圍。"],
    ["MDR 通報", "接獲委外資安偵測與應變服務（MDR）通報，發現異常。"],
    ["名稱本身含資安字樣（只靠名稱過濾）", "本公司接獲委外廠商奇安資安股份有限公司通知，已啟動應變。"],
    ["名稱本身含鑑識字樣（只靠名稱過濾）", "本公司委由數位鑑識股份有限公司提供維運服務。"],
  ];
  for (const [label, text] of cases) assert.deepEqual(names(text), [], label);
});

test("負例：不是第三方、不是名稱、或沒寫名稱", () => {
  const cases = [
    ["子公司不是廠商", "本公司委由子公司環旭電子股份有限公司提供資訊維運服務。"],
    ["本公司／該公司", "接獲廠商本公司通知；供應商該公司表示無影響。"],
    ["萬潤：廠商資料只是名詞", "遭竊取出貨單、廠商資料、匯款記錄等內部機敏資料。"],
    ["只寫網站代管廠商", "本公司官方網站代管廠商遭受網路DDoS攻擊，已啟動防護。"],
    ["只寫委外廠商通知", "本公司接獲委外購物網站服務廠商通知，系統近期發現異常資料存取狀況。"],
    ["三竹：委託下單與廠商無關", "委託下單系統異常與三竹資訊無關。"],
    ["英文通用詞不是廠商", "廠商API發生異常；供應商VPN連線中斷。"],
    ["通用名詞公司", "委由資訊服務股份有限公司提供服務。"],
    ["事後措施：供應商管理", "落實供應商管理並強化資訊安全。"],
  ];
  for (const [label, text] of cases) assert.deepEqual(names(text), [], label);
});

test("負例：名稱前黏了句子片段時不誤抓（寧可漏、不要錯）", () => {
  // 「通知」是動詞，不是名稱的一部分；整段不採用，也不會把「通知順立智慧」當成廠商名
  assert.deepEqual(names("本公司接獲廠商通知順立智慧股份有限公司系統遭攻擊。"), []);
});

test("同一則內同名只出現一次", () => {
  const text = "委由91APP提供之服務；委外廠商91APP通知本公司。";
  assert.deepEqual(names(text), ["91APP"]);
});

// ---------- 2. 合併與對應 -------------------------------------------------
const ent = (name, latin = [], aliases = []) => ({ name, latin, aliases, pat: "test" });
const listed = new Map([["6741", "91APP*-KY"], ["6811", "宏碁資訊"], ["2353", "宏碁"], ["1201", "遠東新"]]);

test("合併：全名相同、英文名相同才算同一家", () => {
  const { rows } = buildVendorIndex([[ent("順立智慧", ["CYBERBIZ"])], [ent("CYBERBIZ")], [ent("順立智慧")]], new Map());
  assert.equal(new Set(rows.flat().map((v) => v.nodeId)).size, 1);
  assert.equal(rows[0][0].name, "順立智慧（CYBERBIZ）");
});

test("合併：混合名開頭的英文字視為英文名（PayNow立吉富 與 PayNow 同一家）", () => {
  const { rows } = buildVendorIndex([[ent("PayNow立吉富線上金流")], [ent("PayNow")]], new Map());
  assert.equal(new Set(rows.flat().map((v) => v.nodeId)).size, 1);
});

test("不誤併：不同全名即使共用中文簡稱也不併（別名不參與合併）", () => {
  const { rows } = buildVendorIndex([[ent("宏碁資訊服務", [], ["宏碁"])], [ent("宏碁電腦", [], ["宏碁"])]], new Map());
  assert.equal(new Set(rows.flat().map((v) => v.nodeId)).size, 2);
});

test("對應上市櫃：名稱以發言公司簡稱開頭（簡稱≥3 字、多出≤3 字）", () => {
  const { rows } = buildVendorIndex([[ent("宏碁資訊服務")], [ent("91APP")], [ent("Commerce")]], listed);
  assert.deepEqual([rows[0][0].nodeId, rows[0][0].listedCode], ["L:6811", "6811"]);
  assert.equal(rows[1][0].nodeId, "L:6741");
  assert.equal(rows[2][0].nodeId, "V:Commerce");
});

test("對應上市櫃的界線：不收太短的簡稱，也不收多出太多字的名稱", () => {
  const { rows } = buildVendorIndex([[ent("遠東新世紀資訊")], [ent("宏碁")]], listed);
  assert.equal(rows[0][0].nodeId, "V:遠東新世紀資訊", "多出 4 字（遠東新世紀資訊 vs 遠東新）不併");
  assert.equal(rows[1][0].listedCode, null, "宏碁 2 字，太短的簡稱不當比對基準；且 2353 不是 6811");
});

test("同一個上市櫃節點的多種寫法併成一個廠商", () => {
  const { rows, vendors } = buildVendorIndex([[ent("宏碁資訊服務")], [ent("宏碁資訊")]], listed);
  assert.equal(rows[0][0].nodeId, rows[1][0].nodeId);
  assert.equal(vendors.size, 1);
});

// ---------- 3. 歷史實列與全表不變式 ---------------------------------------
const rows = parseCsv(await readFile(CSV_PATH, "utf8"));
const g = buildGraph(rows);
const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
const vendorsOn = (date, company) => {
  const evs = g.events.filter((e) => e.date === date && e.company === company);
  assert.ok(evs.length, `找不到 ${date} ${company}（資料被刪了？）`);
  return evs.flatMap((e) => e.vendors);
};

test("黃金案例（正）：這些事件必須連到指定廠商", () => {
  const want = [
    ["2026-12-17", "寬宏藝術", "宏碁資訊"], // 委由…提供；廠商是上市公司，併入 L:6811
    ["2026-12-17", "和泰車", "一起資訊"], // 名單時代漏掉的，抽取器補上
    ["2026-11-12", "和泰車", "順立智慧"],
    ["2026-11-24", "葡萄王", "統一資訊"],
    ["2026-11-19", "崇越", "伊比薩"],
    ["2026-12-03", "永笙-KY", "PayNow立吉富線上金流"],
    ["2026-10-27", "高林", "91APP"],
    ["2026-10-29", "全家", "91APP"],
    ["2026-10-23", "柏文", "91APP"], // 只寫 Commerce Cloud，靠產品別名
  ];
  for (const [d, c, v] of want) assert.ok(vendorsOn(d, c).includes(v), `${d} ${c} 應連到 ${v}，實際：${JSON.stringify(vendorsOn(d, c))}`);
});

test("黃金案例（負）：協助處理方、名詞用法、沒寫名稱的事件不得有廠商", () => {
  const none = [
    ["2024-12-18", "盛群"], // 委外資安公司通報
    ["2025-05-18", "萬潤"], // 廠商資料
    ["2025-03-25", "喬山"], // 委託資安處理公司
    ["2026-08-04", "尼得科超眾"], // 委託外部專業機構鑑識
    ["2026-10-07", "鈊象"], // 委由外部專業資安團隊
    ["2026-11-30", "中華電"], // 委託第三方資安專業機構
    ["2026-08-30", "偉訓"], // 專業資安廠商協助
    ["2026-12-10", "睿禾金碳"], // MDR
    ["2025-09-11", "智擎"], // 網站代管廠商（沒寫名稱）
    ["2025-12-31", "飛宏"], // 同上
    ["2026-11-03", "中天"], // 委外購物網站服務廠商通知（沒寫名稱）
  ];
  for (const [d, c] of none) assert.deepEqual(vendorsOn(d, c), [], `${d} ${c} 不該有廠商`);
});

test("黃金案例：廠商自己的公告不算受牽連，但廠商節點要合在同一個上市櫃節點", () => {
  const own = g.events.filter((e) => e.code === "6811" && e.date === "2026-12-14");
  assert.ok(own.length);
  for (const e of own) assert.deepEqual(e.vendors, []);
  const n = nodeById.get("L:6811");
  assert.equal(n.isVendor, true);
  assert.equal(n.vendorId, "宏碁資訊");
  assert.ok(g.links.some((l) => l.type === "vendor" && l.source === "L:6811" && l.target === "L:6596"));
});

test("不變式：關係沒有懸空、沒有自己連自己", () => {
  for (const l of g.links) {
    assert.ok(nodeById.has(l.source) && nodeById.has(l.target), `懸空連結 ${l.source}>${l.target}`);
    assert.notEqual(l.source, l.target);
  }
});

test("不變式：事件的 vendors 都對得到節點，且不含發言公司自己", () => {
  const byVendorId = new Map(g.nodes.filter((n) => n.vendorId).map((n) => [n.vendorId, n]));
  for (const e of g.events) {
    for (const v of e.vendors) {
      const n = byVendorId.get(v);
      assert.ok(n, `事件 ${e.date} ${e.company} 的廠商 ${v} 沒有對應節點`);
      assert.notEqual(n.id, e.announcer, `${e.date} ${e.company} 把自己當廠商`);
    }
    assert.ok(e.vendors.length <= 4, `${e.date} ${e.company} 抽到 ${e.vendors.length} 家廠商，太多了，疑似誤抓：${e.vendors}`);
  }
});

test("不變式：廠商節點都真的有客戶，名稱不含協助處理方字樣", () => {
  for (const n of g.nodes.filter((x) => x.isVendor)) {
    assert.ok(g.links.some((l) => l.type === "vendor" && l.source === n.id), `${n.id} 是廠商卻沒有客戶`);
    const nm = n.vendorName || n.name;
    assert.ok(!/資安|資訊安全|鑑識|顧問|檢測|調查|子公司|本公司|機關/.test(nm), `廠商名稱不像肇事廠商：${nm}`);
  }
});

test("不變式（出處）：每個廠商的名稱，都能在它某個客戶事件的原文找到", () => {
  const text = (e) => `${e.subject}\n${e.desc}`.replace(/[「」"“”『』]/g, "").replace(/\s+/g, "");
  for (const n of g.nodes.filter((x) => x.isVendor)) {
    const core = (n.vendorName || n.name).replace(/（.*）/, "");
    const hit = g.events.some((e) => e.vendors.includes(n.vendorId) && text(e).includes(core));
    assert.ok(hit, `廠商「${core}」沒有出現在任何一則客戶事件的原文，關係沒有出處`);
  }
});
