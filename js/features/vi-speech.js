// Vietnamese text normalisation for read-aloud: the device's speech engine reads "1.250.000đ",
// "08/12/2026", "14:30", "3,5%" or "TP.HCM" badly (or in English), so they are spelled out first:
// "một triệu hai trăm năm mươi nghìn đồng", "ngày tám tháng mười hai năm hai nghìn không trăm hai mươi sáu"…

const DIGITS = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];

function readTriple(n, full) {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10;
  const out = [];
  if (h > 0 || full) out.push(DIGITS[h], "trăm");
  if (t === 0) { if (u > 0 && (h > 0 || full)) out.push("lẻ"); }
  else if (t === 1) out.push("mười");
  else out.push(DIGITS[t], "mươi");
  if (u > 0) {
    if (u === 1 && t > 1) out.push("mốt");
    else if (u === 4 && t > 1) out.push("tư");
    else if (u === 5 && t > 0) out.push("lăm");
    else out.push(DIGITS[u]);
  }
  return out.join(" ");
}

/** Integer → Vietnamese words: 2026 → "hai nghìn không trăm hai mươi sáu". */
export function numberToVi(value) {
  let n = Math.round(Math.abs(Number(value)));
  if (!Number.isFinite(n)) return String(value);
  if (n === 0) return "không";
  const groups = [];
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
  const words = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (!groups[i]) continue;
    const unit = ["", "nghìn", "triệu"][i % 3] + " tỷ".repeat(Math.floor(i / 3));
    words.push(readTriple(groups[i], i < groups.length - 1), unit.trim());
  }
  return ((Number(value) < 0 ? "âm " : "") + words.filter(Boolean).join(" ")).replace(/\s+/g, " ").trim();
}

const spellDigits = (s) => s.split("").map((d) => DIGITS[+d]).join(" ");

/** "1.250.000" / "1,5" / "3.5" (English decimal) → words. Vietnamese: dot groups thousands, comma is decimal. */
function readNumber(raw) {
  let s = raw;
  let intPart, frac = "";
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) { [intPart, frac = ""] = s.replace(/\./g, "").split(","); }
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) { [intPart, frac = ""] = s.replace(/,/g, "").split("."); }
  else if (/^\d+,\d+$/.test(s)) { [intPart, frac] = s.split(","); }
  else if (/^\d+\.\d{1,2}$/.test(s)) { [intPart, frac] = s.split("."); }
  else intPart = s.replace(/[.,]/g, "");
  if (intPart.length > 15) return spellDigits(intPart);
  let out = numberToVi(Number(intPart));
  if (frac) out += " phẩy " + (frac.length <= 2 && !frac.startsWith("0") ? numberToVi(Number(frac)) : spellDigits(frac));
  return out;
}

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;

const UNITS = [
  ["km/h", "ki lô mét trên giờ"], ["m²", "mét vuông"], ["m2", "mét vuông"], ["m³", "mét khối"], ["km²", "ki lô mét vuông"],
  ["km", "ki lô mét"], ["cm", "xen ti mét"], ["mm", "mi li mét"], ["kg", "ki lô gam"], ["mg", "mi li gam"], ["g", "gam"],
  ["ml", "mi li lít"], ["l", "lít"], ["°C", "độ C"], ["°F", "độ F"], ["GB", "gi ga bai"], ["MB", "mê ga bai"], ["TB", "tê ra bai"],
  ["kWh", "ki lô oát giờ"], ["kW", "ki lô oát"], ["W", "oát"], ["h", "giờ"], ["ph", "phút"], ["m", "mét"],
];

const ABBR = [
  [/\bTP\.\s?HCM\b/g, "Thành phố Hồ Chí Minh"], [/\bTP\.?\s?HN\b/g, "Thành phố Hà Nội"], [/\bTPHCM\b/g, "Thành phố Hồ Chí Minh"],
  [/\bHCM\b/g, "Hồ Chí Minh"], [/\bHN\b/g, "Hà Nội"], [/\bTP\.(?=\s)/g, "thành phố"], [/\bv\.v\.?/g, "vân vân"], [/\bVNĐ\b|\bVND\b/g, "đồng"],
  [/\bUBND\b/g, "Ủy ban nhân dân"], [/\bCTCP\b/g, "công ty cổ phần"], [/\bTNHH\b/g, "trách nhiệm hữu hạn"], [/\bGTGT\b/g, "giá trị gia tăng"],
  [/\bTNCN\b/g, "thu nhập cá nhân"], [/\bBHXH\b/g, "bảo hiểm xã hội"], [/\bSĐT\b/g, "số điện thoại"], [/\bĐT\b/g, "điện thoại"],
  [/\bAI\b/g, "ây ai"], [/\bAPI\b/g, "ây pi ai"], [/\bCEO\b/g, "xi i âu"], [/\bIT\b/g, "ai ti"], [/\bPDF\b/g, "pi đi ép"],
  [/\bExcel\b/g, "ếch xen"], [/\bWord\b/g, "uốt"], [/\bOK\b/gi, "ô kê"], [/\bVN\b/g, "Việt Nam"], [/\bkhg\b/g, "không"], [/\bko\b/g, "không"],
];

/** Plain text (already stripped of markdown) → text a Vietnamese voice reads naturally. */
export function normalizeVi(input) {
  let s = String(input || "");
  s = s.replace(/https?:\/\/\S+/g, " đường dẫn ")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[•·▪►✓✔→←↑↓]/g, ", ");
  for (const [re, w] of ABBR) s = s.replace(re, w);

  // Dates and times first (before numbers lose their slashes and colons).
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m, d, mo, y) => (+d <= 31 && +mo <= 12 ? `ngày ${numberToVi(+d)} tháng ${numberToVi(+mo)} năm ${numberToVi(+y)}` : m));
  s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) => `ngày ${numberToVi(+d)} tháng ${numberToVi(+mo)} năm ${numberToVi(+y)}`);
  s = s.replace(/\b(\d{1,2})\/(\d{4})\b/g, (m, mo, y) => (+mo <= 12 ? `tháng ${numberToVi(+mo)} năm ${numberToVi(+y)}` : m));
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\b(?!\/)/g, (m, d, mo) => (+d <= 31 && +mo <= 12 && +mo > 0 ? `ngày ${numberToVi(+d)} tháng ${numberToVi(+mo)}` : m));
  s = s.replace(/\b([01]?\d|2[0-3])[:h](\d{2})\b/g, (m, h, mi) => `${numberToVi(+h)} giờ${+mi ? " " + numberToVi(+mi) : ""}`);
  s = s.replace(/\b([01]?\d|2[0-3])h\b/g, (m, h) => `${numberToVi(+h)} giờ`);

  // Phone numbers: digit by digit.
  s = s.replace(/(?<![\d.,])(\+84|0)(\d[\d .]{7,12}\d)(?![\d.,])/g, (m, p, rest) => {
    const digits = (p === "+84" ? "84" : "0") + rest.replace(/\D/g, "");
    return digits.length >= 9 && digits.length <= 12 ? (p === "+84" ? "cộng " : "") + spellDigits(digits) : m;
  });

  // Money.
  s = s.replace(new RegExp(String.raw`(${NUM})\s?(tỷ|triệu|nghìn|ngàn|tr|k)?\s?(đồng|đ|₫|vnđ)(?![\p{L}])`, "giu"), (m, n, scale, cur) =>
    `${readNumber(n)}${scale ? " " + ({ tr: "triệu", k: "nghìn", ngàn: "nghìn" }[scale.toLowerCase()] || scale) : ""} đồng`);
  s = s.replace(new RegExp(String.raw`\$\s?(${NUM})(\s?(?:tỷ|triệu|nghìn|k|M|B))?`, "gu"), (m, n, scale) =>
    `${readNumber(n)}${scale ? " " + ({ k: "nghìn", M: "triệu", B: "tỷ" }[scale.trim()] || scale.trim()) : ""} đô la`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s?(USD|EUR|€)`, "gu"), (m, n, cur) => `${readNumber(n)} ${cur === "USD" ? "đô la Mỹ" : "ơ rô"}`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s?k\b`, "gu"), (m, n) => `${readNumber(n)} nghìn`);

  // Percent, ranges, units.
  s = s.replace(new RegExp(String.raw`(?<![\d.,/])(${NUM})\s?[-–]\s?(${NUM})(?![\d/])`, "gu"), (m, a, b) => `${readNumber(a)} đến ${readNumber(b)}`);
  s = s.replace(new RegExp(String.raw`(${NUM})\s?%`, "gu"), (m, n) => `${readNumber(n)} phần trăm`).replace(/(\p{L})\s?%/gu, "$1 phần trăm");
  for (const [u, w] of UNITS) {
    const esc = u.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    s = s.replace(new RegExp(String.raw`(${NUM})\s?${esc}(?![\p{L}\d²³])`, "gu"), (m, n) => `${readNumber(n)} ${w}`);
  }
  s = s.replace(/\bx(\d+)\b/g, (m, n) => `nhân ${numberToVi(+n)}`);
  s = s.replace(/#(\d+)/g, (m, n) => `số ${numberToVi(+n)}`);

  // Every other number.
  s = s.replace(new RegExp(String.raw`(?<![\p{L}])(${NUM})(?![\p{L}])`, "gu"), (m, n) => readNumber(n));
  s = s.replace(/\s*&\s*/g, " và ").replace(/\s*\+\s*/g, " cộng ").replace(/\s*=\s*/g, " bằng ").replace(/\s*\/\s*/g, " trên ");
  return s.replace(/\s+/g, " ").replace(/\s+([,.!?;:])/g, "$1").trim();
}

/** Split text into chunks a speech engine reads reliably (Chrome stops long utterances after ~15 s). */
export function chunkForSpeech(text, max = 200) {
  const sentences = String(text).match(/[^.!?…;:\n]+[.!?…;:\n]*/g) || [];
  const out = [];
  let cur = "";
  for (let s of sentences) {
    s = s.trim();
    if (!s) continue;
    while (s.length > max) {
      const cut = s.lastIndexOf(",", max) > max / 2 ? s.lastIndexOf(",", max) + 1 : s.lastIndexOf(" ", max) > 0 ? s.lastIndexOf(" ", max) : max;
      if (cur) { out.push(cur); cur = ""; }
      out.push(s.slice(0, cut).trim());
      s = s.slice(cut).trim();
    }
    if ((cur + " " + s).trim().length > max) { out.push(cur); cur = s; }
    else cur = (cur + " " + s).trim();
  }
  if (cur) out.push(cur);
  return out.filter(Boolean);
}

const VI_CHARS = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
export const looksVietnamese = (t) => VI_CHARS.test(t);

/** Best Vietnamese voice on this device: natural/neural voices first, then known good ones. */
export function rankVoice(v) {
  const n = v.name.toLowerCase();
  let score = 0;
  if (/natural|neural|online|premium|enhanced|wavenet/.test(n)) score += 100;
  if (/hoaimy|hoài my|namminh|nam minh/.test(n)) score += 60;
  if (/linh/.test(n)) score += 50;
  if (/google/.test(n)) score += 40;
  if (/\ban\b|microsoft an/.test(n)) score += 30;
  if (v.localService) score += 5;
  return score;
}

export function viVoices(voices) {
  return voices.filter((v) => /^vi([-_]|$)/i.test(v.lang)).sort((a, b) => rankVoice(b) - rankVoice(a));
}
