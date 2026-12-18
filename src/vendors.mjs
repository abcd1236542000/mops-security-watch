/**
 * 第三方廠商抽取 — 從重訊文字的「語法」抽出廠商名稱，不靠人工維護的廠商名單。純函式，不碰網路與檔案。
 *
 * 公告對廠商有固定寫法，只認這兩種線索（刻意保守，寧可漏、不要錯）：
 *   A.「委由／委託／委外／交由／係由 ＋ 名稱 ＋ 提供／管理／代管／維運…」  例：委由宏碁資訊服務股份有限公司（以下稱宏碁）提供…
 *   C.「廠商／供應商／業者／服務商／夥伴 ＋ 名稱」                        例：委外服務廠商91APP通知…、廠商「一起資訊有限公司」通知…
 * 名稱只收兩種長相：帶「股份有限公司／有限公司」的全名，和英數字的裸名（91APP、CYBERBIZ）。
 * 裸的中文詞（「協助處理」「通知」「維運」）一律不收——實測雜訊遠多於廠商。
 *
 * 協助處理方（資安／鑑識／顧問…）、子公司、被否定的寫法都不是肇事廠商，見 HELPER_* 與 NOT_VENDOR。
 * 文字裡完全沒寫廠商名（只寫「網站代管廠商」）的事件抽不到，這是資料本身的限制；build_graph --report 會列出來供人工檢視。
 *
 * 實體合併（buildVendorIndex）：同一家廠商在不同事件的寫法（全名、別名、英文名）併成一個；
 * 名稱以某發言公司簡稱開頭者，併入該上市櫃節點（宏碁資訊服務 → 宏碁資訊）。
 * 驗證：test/vendors.test.mjs（合成句正反例＋歷史實列），規則見 AGENTS.md〈廠商抽取〉。
 */

/** 文字抽不出名稱時的產品別名（產品名 → 廠商名）。極少數才需要；新廠商不要加在這裡，先看抽取為什麼沒抽到。 */
export const VENDOR_PRODUCTS = [
  { re: /Commerce\s*Cloud/i, name: "91APP" }, // 部分客戶只寫「委外服務廠商通知其 Commerce Cloud 資料庫…」，沒寫公司名
];

/** 「有廠商字樣」的粗略線索，只給 --report 與測試找「可能漏抽」的事件用，不參與抽取 */
export const VENDOR_CUE = /委由|委託|委外|廠商|供應商|服務商|業者|代管|維運/;

// ---------- 規則常數 ------------------------------------------------------
const CORP_END = /(?:股份有限公司|有限公司|\(股\)公司|（股）公司|公司)$/;
/** 名稱裡出現這些＝協助處理方或機關，不是肇事廠商 */
const HELPER_NAME = /資安|資訊安全|鑑識|顧問|會計|律師|檢測|調查|保全|MDR|SOC|機關/;
/** 線索詞「前面」是這些（例：外部資安廠商X、專業鑑識業者X）＝協助處理方 */
const HELPER_BEFORE = /(?:資安|資訊安全|鑑識|顧問|檢測|調查|專業|協助)[一-鿿]{0,2}$/;
/** 名稱「後面」緊接這些＝它是來協助的（X協助調查、X提供鑑識服務） */
const HELPER_AFTER = /^(?:協助|配合|會同|進行(?:調查|鑑識|檢測)|提供(?:鑑識|調查|檢測|諮詢|顧問|資安|資訊安全))/;
/** 開頭是這些＝不是第三方（本公司、子公司、母公司、外部…） */
const NOT_VENDOR = /^(?:本公司|該公司|其公司|各公司|貴公司|本集團|外部|子公司|孫公司|母公司|關係企業|集團|旗下|所屬)/;
/** 太籠統的名稱（去掉「股份有限公司」後只剩一般名詞） */
const GENERIC_CJK = /^(?:資訊|資訊服務|軟體|科技|系統|網路|電子|雲端|數位|通訊|電信|平台|網站|資料|服務)$/;
const GENERIC_LATIN = /^(?:API|APP|URL|SQL|IIS|VPN|SOC|MDR|ERP|CRM|OTP|HTTP|HTTPS|WEB|DDOS|DNS|FTP|SSH|RDP|CMS|NAS|AWS|GCP|SAAS|IAAS|PAAS|SMS|APK|IOS)$/i;
/** 全名範圍內出現這些動詞＝名稱前面黏了句子片段（例：「91APP通知其…有限公司」），整段不採用 */
const SENTENCE_BITS = /通知|告知|表示|接獲|發現|指出|回報|協助|提供|負責|遭|發生|造成|疑似|不當|取得|公告|說明|管理之/;
const LEAD_CONNECTOR = /^(?:之|為|係|是|等|及|與|即|由|將|已)+/;
const VERB_AFTER_ENTRUST = /^(?:提供|管理|代管|維運|營運|開發|建置|負責|經營|承作)/;

const FULL_Y = /[一-鿿A-Za-z0-9\-.]{2,16}?(?:股份有限公司|有限公司)/y;
const LATIN_Y = /[A-Za-z0-9][A-Za-z0-9\-.]{2,20}/y;
const PAREN_Y = /[（(]([^）)]{0,40})[）)]/y;

// ---------- 小工具 --------------------------------------------------------
const isLatin = (s) => /^[A-Za-z0-9][A-Za-z0-9\-.]*$/.test(s) && /[A-Za-z]/.test(s);
/** 去括號與公司字尾，得到比對用的簡名 */
const norm = (s) => s.replace(/\([^)]*\)|（[^）]*）/g, "").replace(CORP_END, "").replace(/^英屬維京群島商/, "").trim();
/** 比對前的整理：拿掉引號與所有空白（MOPS 在固定寬度硬換行，會把詞切開） */
const clean = (s) => s.replace(/[「」"“”『』]/g, "").replace(/\s+/g, "");

/** 取 t 從 i 開始的名稱：先試全名，句子片段混入就退回英數字裸名。回傳 { raw, end } 或 null */
function nameAt(t, i) {
  FULL_Y.lastIndex = i;
  const f = FULL_Y.exec(t);
  if (f && !SENTENCE_BITS.test(f[0])) return { raw: f[0], end: i + f[0].length };
  LATIN_Y.lastIndex = i;
  const l = LATIN_Y.exec(t);
  if (l) { const raw = l[0].replace(/[-.]+$/, ""); if (isLatin(raw)) return { raw, end: i + raw.length }; }
  return null;
}

/** 讀 i 之後緊接的括號群，回傳 { end, latin, aliases }（英文名、「以下稱X」的別名） */
function trailingParens(t, i) {
  const latin = [], aliases = [];
  let end = i, m;
  for (;;) {
    PAREN_Y.lastIndex = end;
    if (!(m = PAREN_Y.exec(t))) break;
    end = PAREN_Y.lastIndex;
    const body = m[1];
    const al = /^(?:以下|下)(?:簡)?稱(.+)$/.exec(body);
    if (al) { (isLatin(al[1]) ? latin : aliases).push(isLatin(al[1]) ? al[1] : norm(al[1])); continue; }
    if (isLatin(body) && body.length >= 3) latin.push(body);
  }
  return { end, latin, aliases };
}

/**
 * 從一則重訊的主旨＋說明抽出第三方廠商。
 * 回傳 [{ name, latin:[英文名], aliases:[中文簡稱], pat }]；name 已去掉「股份有限公司」。同一則內同名只出現一次。
 */
export function extractVendors(subject, desc) {
  const t = clean(`${subject}\n${desc}`);
  const byName = new Map();
  const accept = (raw, end, pat) => {
    const name = raw.replace(LEAD_CONNECTOR, "");
    const k = norm(name);
    if (k.length < 2 || NOT_VENDOR.test(name) || HELPER_NAME.test(name) || GENERIC_CJK.test(k) || (isLatin(k) && GENERIC_LATIN.test(k))) return;
    const tail = trailingParens(t, end);
    if (HELPER_AFTER.test(t.slice(tail.end, tail.end + 8))) return;
    const prev = byName.get(k) ?? { name: k, latin: [], aliases: [], pat };
    for (const x of tail.latin) if (!prev.latin.some((y) => y.toUpperCase() === x.toUpperCase())) prev.latin.push(x);
    for (const x of tail.aliases) if (!prev.aliases.includes(x)) prev.aliases.push(x);
    byName.set(k, prev);
  };
  // A：委由／委託… ＋ 名稱 ＋ 提供／管理…（名稱後可夾「（以下稱X）」）
  for (const m of t.matchAll(/(?:委由|委託|委外予?|交由|係由)/g)) {
    const n = nameAt(t, m.index + m[0].length);
    if (!n) continue;
    const tail = trailingParens(t, n.end);
    if (VERB_AFTER_ENTRUST.test(t.slice(tail.end, tail.end + 4))) accept(n.raw, n.end, "委由…提供");
  }
  // C：廠商／供應商… ＋ 名稱（可隔一個冒號或左括號）
  for (const m of t.matchAll(/(?:廠商|供應商|業者|服務商|夥伴)[（(：:]?/g)) {
    if (HELPER_BEFORE.test(t.slice(Math.max(0, m.index - 6), m.index))) continue;
    const n = nameAt(t, m.index + m[0].length);
    if (n) accept(n.raw, n.end, "廠商X");
  }
  // 產品別名：文字沒寫廠商名、只寫產品名時
  for (const p of VENDOR_PRODUCTS) if (p.re.test(t) && !byName.has(p.name)) byName.set(p.name, { name: p.name, latin: [], aliases: [], pat: "產品別名" });
  return [...byName.values()];
}

// ---------- 實體合併與對應 ------------------------------------------------
const latinKey = (s) => `l:${s.toUpperCase()}`;
const nameKey = (n) => (isLatin(n) ? latinKey(n) : `n:${n}`);

/**
 * 把每則事件抽到的廠商合併成實體，並對應到上市櫃節點。
 * perRow：每則事件的 extractVendors 結果（陣列的陣列）；listedByCode：Map<公司代號, 公司名稱>（所有發言公司）。
 * 合併依據只有「全名相同」與「英文名相同」；中文簡稱（以下稱宏碁）不參與，避免不同公司共用簡稱而被併在一起。
 * 回傳 { rows: 每則事件的 [{ vendorId, name, nodeId, listedCode }], vendors: Map<nodeId, { vendorId, name, listedCode, members, rowIdx }> }
 */
export function buildVendorIndex(perRow, listedByCode) {
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { for (const x of [a, b]) if (!parent.has(x)) parent.set(x, x); parent.set(find(a), find(b)); };
  const keysOf = (e) => {
    const lead = /^[A-Za-z][A-Za-z0-9\-.]{2,}/.exec(e.name)?.[0]; // 「PayNow立吉富線上金流」→ PayNow
    return [nameKey(e.name), ...e.latin.map(latinKey), ...(lead && lead !== e.name ? [latinKey(lead)] : [])];
  };
  for (const list of perRow) for (const e of list) { const ks = keysOf(e); for (const k of ks) union(ks[0], k); }

  // 每個群組：成員名稱（含英文名）與出現的事件
  const groups = new Map();
  perRow.forEach((list, i) => {
    for (const e of list) {
      const g = groups.get(find(nameKey(e.name))) ?? groups.set(find(nameKey(e.name)), { names: [], latin: [], rows: new Set() }).get(find(nameKey(e.name)));
      for (const n of [e.name]) if (!g.names.includes(n)) g.names.push(n);
      for (const l of e.latin) if (!g.latin.some((x) => x.toUpperCase() === l.toUpperCase())) g.latin.push(l);
      g.rows.add(i);
    }
  });

  // 上市櫃對應：成員名稱以某發言公司簡稱開頭（簡稱≥3 字、多出的字≤3）
  const listedBases = [...listedByCode].map(([code, nm]) => [code, nm.replace(/[*\-KY]+$/g, "")]).filter(([, b]) => b.length >= 3);
  const matchListed = (member) => {
    const up = member.toUpperCase();
    let best = null;
    for (const [code, base] of listedBases) {
      const b = base.toUpperCase();
      if (up.startsWith(b) && up.length - b.length <= 3 && (!best || b.length > best.len)) best = { code, base, len: b.length };
    }
    return best;
  };

  const vendors = new Map(); // nodeId -> info
  const rowsOf = perRow.map(() => []);
  for (const g of groups.values()) {
    const members = [...g.names, ...g.latin];
    let hit = null;
    for (const m of members) { const h = matchListed(m); if (h && (!hit || h.len > hit.len)) hit = h; }
    const cjk = g.names.filter((n) => /[一-鿿]/.test(n)).sort((a, b) => b.length - a.length)[0];
    const canonical = cjk ?? g.names[0];
    const latinAlias = g.latin.find((l) => l.toUpperCase() !== canonical.toUpperCase() && !canonical.toUpperCase().includes(l.toUpperCase()));
    const display = cjk && latinAlias ? `${cjk}（${latinAlias}）` : canonical;
    const info = hit
      ? { vendorId: hit.base, name: hit.base, nodeId: `L:${hit.code}`, listedCode: hit.code }
      : { vendorId: canonical, name: display, nodeId: `V:${canonical}`, listedCode: null };
    const cur = vendors.get(info.nodeId) ?? { ...info, members: [], rowIdx: new Set() };
    for (const m of members) if (!cur.members.includes(m)) cur.members.push(m);
    for (const i of g.rows) cur.rowIdx.add(i);
    vendors.set(info.nodeId, cur);
  }
  for (const v of vendors.values()) for (const i of v.rowIdx) rowsOf[i].push({ vendorId: v.vendorId, name: v.name, nodeId: v.nodeId, listedCode: v.listedCode });
  return { rows: rowsOf, vendors };
}
