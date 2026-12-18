#!/usr/bin/env node
/**
 * 資安事件知識圖譜產生器 — 讀 data/mops_security_events.csv，產出自足的 _site/index.html（零依賴，Node 18+）
 *
 * 圖譜的實體與關係「全部來自重訊文字」，不引入外部知識，所以每條關係都有出處：
 *   - 子公司關係：主旨寫「代（重要）子公司 X 公告…」「X 子公司」→ 母公司 —子公司→ X
 *   - 委外廠商關係：從說明／主旨的語法抽出的廠商（見 vendors.mjs，不靠名單）→ 受影響的企業
 *   說明沒點名廠商的委外事件，不會硬湊關係（--report 會列出「有廠商字樣但沒抽到」的事件供人工檢視）。
 *
 * 用法：
 *   node src/build_graph.mjs            # 產生 _site/index.html（用瀏覽器直接開啟即可）
 *   node src/build_graph.mjs --report   # 另外印出抽取結果供人工檢查
 *   node src/build_graph.mjs --csv a.csv --template t.html --out g.html
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, relative } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { parseCsv } from "./csv.mjs";
import { CSV_PATH, TEMPLATE_PATH, GRAPH_PATH } from "./paths.mjs";
import { extractVendors, buildVendorIndex, VENDOR_CUE } from "./vendors.mjs";

// ---------- 設定 ----------------------------------------------------------
const CATEGORIES = ["直接攻擊", "委外供應鏈", "個資外洩"]; // 顏色位置固定，不隨篩選改變
/** 子公司名稱到此為止的字樣（之後是事件描述） */
const STOP = /公告|說明|發布|發生|之線上|線上|電商|疑似|接獲|遭受|遭|資訊系統|資通安全|資訊安全|資安|網路(?:資安|攻擊|安全)|委外|之部|部分|部份|，|,/;
const NOT_A_NAME = /^(重要|本公司|該|其|各|所屬|旗下)$/;

// ---------- 小工具 --------------------------------------------------------
const rocToIso = (s) => { const m = /^(\d{2,3})\/(\d{2})\/(\d{2})$/.exec(s); return m ? `${+m[1] + 1911}-${m[2]}-${m[3]}` : s; };
const shortName = (s) => s.replace(/股份有限公司|\(股\)公司|（股）公司|有限公司/g, "").replace(/^英屬維京群島商/, "").replace(/公司$/, "").trim() || s;
const uniq = (a) => [...new Set(a)];

/** 從主旨抽出「受影響的子公司」名稱；抽不到（例如只寫「本公司及子公司」）回傳 [] */
export function subsidiariesOf(subject) {
  const s = subject.replace(/[「」"“”『』]/g, "");
  const found = [];
  const fwd = /(?:子公司|孫公司)(.+)/.exec(s);
  if (fwd) {
    const cut = fwd[1].search(STOP);
    const seg = cut === -1 ? fwd[1] : fwd[1].slice(0, cut);
    found.push(...seg.split(/及|、/)); // 不拆「和」：它常是公司名的一部分（和泰…）
  }
  if (!found.length || found.every((n) => !n.trim())) {
    const rev = /及([^及，,、]{2,14})(?:子公司|孫公司)/.exec(s); // 例：本公司及泛泰醫療子公司
    if (rev) found.push(rev[1]);
  }
  return uniq(found.map((n) => n.replace(/之$/, "").replace(/^之/, "").trim()).filter((n) => n.length >= 2 && !NOT_A_NAME.test(n)));
}

// ---------- 建圖 ----------------------------------------------------------
export function buildGraph(rows) {
  const nodes = new Map(); // id -> node
  const linkSet = new Map(); // "s>t>type" -> link
  const events = [];

  const listedByCode = new Map();
  for (const r of rows) if (!listedByCode.has(r.公司代號)) listedByCode.set(r.公司代號, r.公司名稱);
  const getNode = (id, init) => nodes.get(id) ?? nodes.set(id, { events: [], ...init, id }).get(id);
  const addLink = (source, target, type) => { if (source !== target) linkSet.set(`${source}>${target}>${type}`, { source, target, type }); };

  // 先建立所有發言公司（上市櫃）節點
  for (const [code, name] of listedByCode) getNode(`L:${code}`, { name, type: "listed", code });
  // 廠商：從每則重訊的語法抽出，合併同一家的不同寫法，名稱以某發言公司簡稱開頭者併入該上市櫃節點
  const vi = buildVendorIndex(rows.map((r) => extractVendors(r.主旨, r.說明)), listedByCode);
  // 廠商節點只在「真的有外部關係」時才建立；廠商本身是上市櫃公司者，標記在同一個節點上
  const markVendor = (v) => {
    if (v.listedCode) { const n = nodes.get(v.nodeId); n.isVendor = true; n.vendorId = v.vendorId; n.vendorName = v.name; }
    else getNode(v.nodeId, { name: v.name, type: "vendor", isVendor: true, vendorId: v.vendorId });
  };

  // 子公司名稱 → 若與「另一家」上市櫃公司同名（前綴相符、至少 3 字）就併成同一節點
  const resolveSub = (parentCode, rawName) => {
    const nm = shortName(rawName);
    for (const [code, listedName] of listedByCode) {
      if (code === parentCode || listedName.length < 3) continue;
      if (nm.startsWith(listedName.replace(/[*\-KY]+$/g, "")) && listedName.replace(/[*\-KY]+$/g, "").length >= 3) return { id: `L:${code}`, merged: true };
    }
    return { id: `S:${nm}`, merged: false, nm, rawName };
  };

  rows.forEach((r, i) => {
    const announcer = `L:${r.公司代號}`;
    const subs = subsidiariesOf(r.主旨).map((n) => resolveSub(r.公司代號, n));
    const affected = [];
    for (const s of subs) {
      if (!s.merged) getNode(s.id, { name: s.nm, fullName: s.rawName, type: "sub" });
      addLink(announcer, s.id, "subsidiary");
      affected.push(s.id);
    }
    // 廠商自己發的重訊（發言公司就是該廠商）不算「受廠商牽連」
    const vendExternal = vi.rows[i].filter((v) => v.nodeId !== announcer);
    const targets = affected.length ? affected : [announcer];
    for (const v of vendExternal) { markVendor(v); for (const t of targets) addLink(v.nodeId, t, "vendor"); }
    const ev = {
      id: i, date: rocToIso(r.發言日期), time: r.發言時間, code: r.公司代號, company: r.公司名稱,
      category: r.分類, subject: r.主旨, desc: r.說明, url: r.連結, clause: r.符合條款, follow: r.後續說明 === "Y",
      announcer, affected: uniq([announcer, ...affected]), vendors: vendExternal.map((v) => v.vendorId),
      groupWide: !subs.length && /及(?:重要)?子公司/.test(r.主旨),
    };
    events.push(ev);
    for (const nid of uniq(affected.length ? affected : [announcer])) nodes.get(nid).events.push(ev.id);
    if (affected.length) nodes.get(announcer).events.push(ev.id); // 母公司也算（它是公告者）
  });

  // 每個節點的主要分類：事件最多者，同數取最新；之後固定，不隨篩選改色
  const dominant = (evs) => {
    const cnt = {}; for (const e of evs) cnt[e.category] = (cnt[e.category] ?? 0) + 1;
    const latest = evs.reduce((a, b) => (a.date + a.time >= b.date + b.time ? a : b));
    return Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || (b === latest.category) - (a === latest.category))[0];
  };
  for (const n of nodes.values()) {
    const evs = n.events.map((id) => events[id]);
    if (!evs.length) continue; // 沒有自己的事件者（純廠商節點）稍後依客戶的事件決定
    n.category = dominant(evs);
  }
  // 純廠商節點（自己沒發重訊）：沿用客戶事件裡最多的分類，讓樞紐與周邊顏色一致
  for (const n of nodes.values()) {
    if (n.events.length) continue;
    const clientEvs = uniq([...linkSet.values()].filter((l) => l.type === "vendor" && l.source === n.id).flatMap((l) => nodes.get(l.target)?.events ?? [])).map((id) => events[id]);
    n.category = clientEvs.length ? dominant(clientEvs) : n.type === "vendor" ? "委外供應鏈" : "直接攻擊";
  }
  // 沒有任何關係、也沒有事件的節點（理論上不會有）移除
  const links = [...linkSet.values()];
  const keep = new Set(links.flatMap((l) => [l.source, l.target]));
  for (const [id, n] of [...nodes]) if (!n.events.length && !keep.has(id)) nodes.delete(id);
  // 廠商節點的事件 = 其客戶的事件（供詳情面板用，這裡只放自己發的）
  const asOf = events.reduce((m, e) => (e.date > m ? e.date : m), "");
  return { categories: CATEGORIES, asOf, nodes: [...nodes.values()], links, events };
}

// ---------- 報告 ----------------------------------------------------------
function report(rows, g) {
  const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  const nm = (id) => byId[id]?.name ?? id;
  const typeCount = {}; for (const n of g.nodes) typeCount[n.type] = (typeCount[n.type] ?? 0) + 1;
  console.log(`\n節點 ${g.nodes.length}`, typeCount, `｜關係 ${g.links.length}`, { 子公司: g.links.filter((l) => l.type === "subsidiary").length, 委外廠商: g.links.filter((l) => l.type === "vendor").length }, `｜重訊 ${g.events.length}｜資料至 ${g.asOf}`);

  console.log("\n— 子公司抽取（主旨 → 結果）—");
  for (const r of rows) { const subs = subsidiariesOf(r.主旨); if (subs.length || /子公司|孫公司/.test(r.主旨)) console.log(`  ${r.公司名稱.padEnd(8)} ｜${r.主旨.slice(0, 44).padEnd(44)} → ${subs.length ? subs.join(" ／ ") : "（集團層級，未具名）"}`); }

  console.log("\n— 子公司併入上市櫃節點 —");
  for (const l of g.links.filter((l) => l.type === "subsidiary" && l.target.startsWith("L:"))) console.log(`  ${nm(l.source)} —子公司→ ${nm(l.target)}（上市櫃）`);

  // 廠商關係（自動抽取）：每個廠商節點連到哪些客戶。看有沒有不像廠商的名稱混進來
  console.log("\n— 廠商關係（自動抽取；請看有沒有不像廠商的名稱）—");
  for (const v of g.nodes.filter((n) => n.isVendor)) {
    const ls = g.links.filter((l) => l.type === "vendor" && l.source === v.id);
    console.log(`  ${(v.vendorName || v.name).padEnd(14)}${v.type === "listed" ? `（上市櫃 ${v.code}）` : ""}：${ls.length} 家 → ${ls.map((l) => nm(l.target)).join("、")}`);
  }

  // 有廠商字樣、卻沒抽到廠商的事件（所有分類；廠商自己發的公告不算）。多半是說明本來就沒寫廠商名；
  // 若看到寫得很明確的名稱，代表抽取規則漏了寫法：先補測試的正例，再改 src/vendors.mjs（不要只把名字加進名單）。
  const unnamed = g.events.filter((e) => e.category !== "其他" && !e.vendors.length && VENDOR_CUE.test(`${e.subject}\n${e.desc}`.replace(/\s+/g, "")) && !g.nodes.find((n) => n.id === e.announcer)?.isVendor);
  console.log(`\n— 有廠商字樣但沒抽到廠商：${unnamed.length} 則（不建立關係）—`);
  for (const e of unnamed) { const t = e.desc.replace(/\s+/g, ""); const m = VENDOR_CUE.exec(t); console.log(`  ${e.date} ${e.company.padEnd(8)} ${e.category.padEnd(5)} ｜${(m ? t.slice(Math.max(0, m.index - 4), m.index + 30) : e.subject).slice(0, 40)}`); }

  // 這些事件裡「廠商字樣附近出現的公司全名」：抽取器刻意略過的（協助處理方、子公司…），人工確認略過得對不對
  const cand = {};
  for (const e of unnamed) { const t = e.desc.replace(/\s+/g, ""); for (const m of t.matchAll(new RegExp(`(?:${VENDOR_CUE.source})[^。]{0,30}?([一-鿿A-Za-z0-9]{2,16}(?:股份有限公司|有限公司))`, "g"))) cand[m[1]] = (cand[m[1]] ?? 0) + 1; }
  console.log("\n— 抽取器略過的公司全名候選（確認都是協助處理方／子公司等非肇事廠商）—", cand);

  const deg = {}; for (const l of g.links) { deg[l.source] = (deg[l.source] ?? 0) + 1; deg[l.target] = (deg[l.target] ?? 0) + 1; }
  console.log(`\n— 無任何關係的節點：${g.nodes.filter((n) => !deg[n.id]).length}／${g.nodes.length}`);
}

// ---------- 主流程 --------------------------------------------------------
async function main() {
  const { values: o } = parseArgs({ options: {
    csv: { type: "string", default: CSV_PATH },
    template: { type: "string", default: TEMPLATE_PATH },
    out: { type: "string", default: GRAPH_PATH },
    report: { type: "boolean", default: false },
  } });
  const rows = parseCsv(await readFile(o.csv, "utf8"));
  const g = buildGraph(rows);
  if (o.report) report(rows, g);
  let tpl;
  try { tpl = await readFile(o.template, "utf8"); } catch { console.error(`[info] 找不到樣板 ${o.template}，只輸出報告`); return; }
  g.generatedAt = new Date().toISOString();
  // </ 與 U+2028/9 會破壞 <script> 內的 JSON，先跳脫
  const json = JSON.stringify(g).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  if (!tpl.includes("/*__GRAPH_DATA__*/")) throw new Error("樣板缺少 /*__GRAPH_DATA__*/ 佔位符");
  await mkdir(dirname(o.out), { recursive: true });
  await writeFile(o.out, tpl.replace("/*__GRAPH_DATA__*/", () => json), "utf8");
  console.error(`[info] ${g.nodes.length} 個節點、${g.links.length} 條關係、${g.events.length} 則重訊 → ${relative(process.cwd(), o.out) || o.out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error("[fatal]", e); process.exit(2); });
