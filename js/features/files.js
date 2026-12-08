// Attachments: images (resized, sent to vision models) and documents (text extracted and put in context).
import { state } from "../state.js";
import { el, toast, ICON, $, fmtNum, estimateTokens } from "../ui.js";

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|js|mjs|ts|tsx|jsx|py|java|kt|swift|c|h|cpp|hpp|cs|go|rs|rb|php|sh|bash|zsh|sql|ya?ml|toml|ini|env|log|tex|srt|vtt|r|m|scala|dart|lua|pl|vue|svelte)$/i;
const MAX_CHARS = 300_000;

export function resizeImage(file, max = 1280) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

export async function pdfText(file) {
  const base = new URL("../../vendor/pdfjs/", import.meta.url).href;
  const pdfjs = await import(base + "pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    pages.push(`--- Trang ${p} ---\n` + tc.items.map((it) => it.str + (it.hasEOL ? "\n" : " ")).join(""));
  }
  return pages.join("\n\n");
}

/** Extract text from a document file; throws for unsupported types. */
export async function readTextFile(file) {
  let text;
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) text = await pdfText(file);
  else if (/\.(xlsx|xlsm)$/i.test(file.name)) text = await (await import("./sheets.js")).spreadsheetText(file);
  else if (/\.docx$/i.test(file.name)) text = await (await import("./sheets.js")).docxText(file);
  else if (file.type.startsWith("text/") || TEXT_EXT.test(file.name) || file.type === "application/json") text = await file.text();
  else throw new Error(`Chưa hỗ trợ loại file “${file.name}” (hỗ trợ: ảnh, PDF, Word, Excel, văn bản, code, CSV, JSON).`);
  if (text.length > MAX_CHARS) {
    toast(`“${file.name}” quá dài, chỉ lấy ${fmtNum(MAX_CHARS)} ký tự đầu.`);
    text = text.slice(0, MAX_CHARS);
  }
  return text;
}

export async function addFiles(fileList) {
  for (const f of fileList) {
    try {
      if (f.type.startsWith("image/")) state.pendingImages.push(await resizeImage(f));
      else state.pendingFiles.push({ name: f.name, size: f.size, text: await readTextFile(f) });
    } catch (e) {
      toast(e.message || "Không đọc được " + f.name, 4000);
    }
  }
  renderAttachments();
}

export function fileChip(f, onRemove) {
  return el("div", { class: "file-chip", title: f.name },
    el("span", { class: "fc-icon", html: ICON.file }),
    el("span", { class: "fc-body" }, el("span", { class: "fc-name", text: f.name }), el("span", { class: "fc-meta", text: `~${fmtNum(estimateTokens(f.text))} tokens` })),
    onRemove && el("button", { class: "fc-x", "aria-label": "Bỏ", text: "×", onclick: onRemove }));
}

export function renderAttachments() {
  const box = $("#attachments");
  box.innerHTML = "";
  box.hidden = !state.pendingImages.length && !state.pendingFiles.length;
  state.pendingImages.forEach((src, i) => {
    box.append(el("div", { class: "att" }, el("img", { src, alt: "" }),
      el("button", { "aria-label": "Bỏ ảnh", text: "×", onclick: () => { state.pendingImages.splice(i, 1); renderAttachments(); } })));
  });
  state.pendingFiles.forEach((f, i) => box.append(fileChip(f, () => { state.pendingFiles.splice(i, 1); renderAttachments(); })));
  document.dispatchEvent(new Event("composer-change"));
}

/** User message text as sent to the API: attached documents first, wrapped in tags. */
export function withFiles(text, files) {
  if (!files?.length) return text;
  const docs = files.map((f) => `<file name="${f.name}">\n${f.text}\n</file>`).join("\n\n");
  return `${docs}\n\n${text}`;
}
