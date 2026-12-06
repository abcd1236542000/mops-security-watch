/**
 * 分類規則：一則重訊「要不要收錄」與「歸哪一類」。純函式、不碰網路與檔案；改規則時只動這個檔。
 * 各常數的用意、改規則後的流程見 AGENTS.md〈分類規則〉。
 */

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
const STRONG_BODY = /駭客|被駭|勒索|暗網|網路攻擊|遭受?(到)?(網路|駭客)?攻擊|受(到)?攻擊|遭(受|到)?入侵|被入侵|入侵(本公司|公司)?(系統|網路|伺服器|主機|資料庫)|DDoS|惡意程式|惡意軟體|電腦病毒|加密攻擊|(資安|資通安全|資訊安全|網路安全)事件|資料外洩|個資外洩|外洩|未經?授權(存取|登入|擷取)|非法(擷取|存取|入侵)|遭竊取/i;
// 分類為單一標籤，「先符合者勝出」，所以順序就是優先序：
// 個資外洩描述「結果」（資料外洩了），優先於描述「原因」的委外供應鏈；廠商造成的外洩仍歸個資外洩，
// 廠商關係另由 build_graph.mjs 的圖譜（委外廠商虛線）呈現。
const CATEGORIES = [
  ["個資外洩", /個資|個人資料|外洩|洩漏|洩露|未經?授權(?:之)?(?:存取|登入|擷取|取得)|非法(?:存取|擷取|取得)|遭(?:竊取|擷取)/],
  ["委外供應鏈", /委外|廠商|91APP|供應商|合作夥伴/i],
  ["直接攻擊", /駭客|勒索|網路攻擊|入侵|DDoS|惡意軟體|惡意程式|資安事件|資通安全事件|資訊安全事件|網路安全事件/i],
];
export const FOLLOW_UP = /後續|補充|更正|修正|進度/;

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
