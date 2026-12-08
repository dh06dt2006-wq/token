// Office files without a library: a small ZIP reader/writer plus Excel (.xlsx) read & write and
// Word (.docx) text extraction. Used by attachments, workspace files and the create_file tool.

// ---------------- ZIP ----------------

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

async function inflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw");
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer());
}

/** Map of path → () => Promise<Uint8Array> for the entries of a ZIP file. */
export async function unzip(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Không phải file ZIP/Office hợp lệ");
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const files = {};
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (u32(b, p) !== 0x02014b50) break;
    const method = u16(b, p + 10);
    const size = u32(b, p + 20);
    const nameLen = u16(b, p + 28), extraLen = u16(b, p + 30), commentLen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    files[name] = async () => {
      const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
      const raw = b.subarray(start, start + size);
      if (method === 0) return raw;
      if (method === 8) return inflateRaw(raw);
      throw new Error("Kiểu nén ZIP không hỗ trợ: " + method);
    };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const x of bytes) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a ZIP (stored, no compression) from {path: string|Uint8Array}. */
export function zip(entries) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const le = (n, bytes) => { const a = new Uint8Array(bytes); for (let i = 0; i < bytes; i++) a[i] = (n >>> (8 * i)) & 0xff; return a; };
  for (const [name, content] of Object.entries(entries)) {
    const data = typeof content === "string" ? enc.encode(content) : content;
    const nameB = enc.encode(name);
    const crc = crc32(data);
    const common = [le(20, 2), le(0x0800, 2), le(0, 2), le(0, 2), le(0x21, 2), le(crc, 4), le(data.length, 4), le(data.length, 4), le(nameB.length, 2), le(0, 2)];
    const header = [le(0x04034b50, 4), ...common, nameB];
    chunks.push(...header, data);
    central.push(le(0x02014b50, 4), le(20, 2), ...common, le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(offset, 4), nameB);
    offset += header.reduce((s, a) => s + a.length, 0) + data.length;
  }
  const cdSize = central.reduce((s, a) => s + a.length, 0);
  const n = Object.keys(entries).length;
  const end = [le(0x06054b50, 4), le(0, 2), le(0, 2), le(n, 2), le(n, 2), le(cdSize, 4), le(offset, 4), le(0, 2)];
  return new Blob([...chunks, ...central, ...end]);
}

// ---------------- XLSX read ----------------

const xml = (s) => new DOMParser().parseFromString(s, "application/xml");
const text = async (files, path) => (files[path] ? new TextDecoder().decode(await files[path]()) : null);

function colIndex(ref) {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** [{name, rows: [[cell…]…]}] — values as shown (numbers as numbers, formulas → cached value). */
export async function readXlsx(blob) {
  const files = await unzip(blob);
  const shared = [];
  const ss = await text(files, "xl/sharedStrings.xml");
  if (ss) for (const si of xml(ss).getElementsByTagName("si")) shared.push([...si.getElementsByTagName("t")].map((t) => t.textContent).join(""));
  const wb = xml(await text(files, "xl/workbook.xml"));
  const rels = xml((await text(files, "xl/_rels/workbook.xml.rels")) || "<r/>");
  const target = {};
  for (const r of rels.getElementsByTagName("Relationship")) target[r.getAttribute("Id")] = r.getAttribute("Target");
  const sheets = [];
  for (const s of wb.getElementsByTagName("sheet")) {
    const rid = s.getAttribute("r:id") || s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    let path = target[rid] || "";
    path = path.startsWith("/") ? path.slice(1) : "xl/" + path.replace(/^\.\//, "");
    const sx = await text(files, path);
    if (!sx) continue;
    const rows = [];
    for (const row of xml(sx).getElementsByTagName("row")) {
      const r = Number(row.getAttribute("r")) - 1 || rows.length;
      const cells = [];
      for (const c of row.getElementsByTagName("c")) {
        const t = c.getAttribute("t");
        const v = c.getElementsByTagName("v")[0]?.textContent;
        let val;
        if (t === "s") val = shared[Number(v)];
        else if (t === "inlineStr") val = [...c.getElementsByTagName("t")].map((x) => x.textContent).join("");
        else if (t === "b") val = v === "1";
        else if (t === "str" || t === "e") val = v ?? "";
        else val = v == null ? "" : Number(v);
        cells[colIndex(c.getAttribute("r") || "A")] = val;
      }
      rows[r] = Array.from(cells, (x) => x ?? "");
    }
    sheets.push({ name: s.getAttribute("name"), rows: Array.from(rows, (x) => x || []) });
  }
  return sheets;
}

const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

/** Spreadsheet as text for the model: one CSV block per sheet. */
export async function spreadsheetText(blob) {
  const sheets = await readXlsx(blob);
  return sheets.map((s) => `## Sheet: ${s.name} (${s.rows.length} dòng)\n` + s.rows.map((r) => r.map(csvCell).join(",")).join("\n")).join("\n\n");
}

// ---------------- DOCX read ----------------

export async function docxText(blob) {
  const files = await unzip(blob);
  const doc = xml(await text(files, "word/document.xml"));
  const out = [];
  for (const p of doc.getElementsByTagName("w:p")) {
    let line = "";
    for (const n of p.getElementsByTagName("*")) {
      if (n.tagName === "w:t") line += n.textContent;
      else if (n.tagName === "w:tab") line += "\t";
      else if (n.tagName === "w:br") line += "\n";
    }
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------- XLSX write ----------------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const colName = (i) => { let s = ""; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

/**
 * sheets: [{name, rows: [[…]]}] → .xlsx Blob. Numbers stay numbers; strings starting with "="
 * become formulas; the first row is bold (header).
 */
export function writeXlsx(sheets) {
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(String(s.name || "Sheet" + (i + 1)).slice(0, 31).replace(/[\\/?*[\]:]/g, "_"))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.##"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`,
  };
  sheets.forEach((s, i) => {
    const rows = (s.rows || []).map((row, r) => `<row r="${r + 1}">${(row || []).map((v, c) => {
      const ref = colName(c) + (r + 1);
      const style = r === 0 ? ' s="1"' : "";
      if (v === null || v === undefined || v === "") return "";
      if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${style || ' s="2"'}><v>${v}</v></c>`;
      if (typeof v === "boolean") return `<c r="${ref}" t="b"${style}><v>${v ? 1 : 0}</v></c>`;
      const str = String(v);
      if (str.startsWith("=")) return `<c r="${ref}"${style}><f>${esc(str.slice(1))}</f></c>`;
      return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(str)}</t></is></c>`;
    }).join("")}</row>`).join("");
    const widths = Array.from({ length: Math.max(0, ...(s.rows || []).map((r) => (r || []).length)) }, (_, c) =>
      Math.min(60, Math.max(8, ...(s.rows || []).map((r) => String(r?.[c] ?? "").length + 2))));
    const cols = widths.length ? `<cols>${widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : "";
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData></worksheet>`;
  });
  return new Blob([zip(files)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
