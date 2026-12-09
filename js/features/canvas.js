// Canvas: edit an answer (text or code) side by side with the chat. Select a passage and ask the
// model to rewrite just that part, or use a quick action on the whole text. Every change keeps a
// version. Stored in conv.canvas, so it is encrypted and synced like the rest of the conversation.
import { settings, state } from "../state.js";
import { put } from "../store.js";
import { complete } from "../api.js";
import { splitThinking } from "../agent.js";
import { $, el, ICON, toast, copyText, download } from "../ui.js";

const MAX_VERSIONS = 30;
let panel = null;
let panelConv = null;

const QUICK = [
  ["Ngắn hơn", "Rút gọn còn khoảng một nửa, giữ ý chính."],
  ["Dài hơn", "Viết chi tiết hơn, bổ sung ví dụ và giải thích, giữ giọng văn."],
  ["Trang trọng", "Viết lại với giọng văn trang trọng, chuyên nghiệp."],
  ["Thân thiện", "Viết lại với giọng văn gần gũi, thân thiện."],
  ["Sửa chính tả", "Chỉ sửa lỗi chính tả, ngữ pháp và dấu câu; không đổi nội dung."],
  ["Dịch Anh ↔ Việt", "Nếu văn bản là tiếng Việt thì dịch sang tiếng Anh, ngược lại dịch sang tiếng Việt. Giữ nguyên định dạng."],
];

/** Strip <think> and a wrapping ``` fence the model may add. */
export function cleanRewrite(text) {
  let s = splitThinking(text || "").answer.trim();
  const m = s.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (m) s = m[1];
  return s;
}

export function closeCanvas() {
  panel?.remove();
  panel = null;
  panelConv = null;
}

export function openCanvas(conv = state.current, initial) {
  if (!conv) return toast("Hãy mở một cuộc trò chuyện trước");
  closeCanvas();
  $("#artifactPanel").hidden = true;
  if (initial != null && conv.canvas?.content !== initial) {
    conv.canvas ||= { content: "", versions: [] };
    if (conv.canvas.content) pushVersion(conv, "Trước khi mở nội dung mới");
    conv.canvas.content = initial;
    pushVersion(conv, "Mở từ câu trả lời");
  }
  conv.canvas ||= { content: "", versions: [] };
  const cv = conv.canvas;
  const save = () => put("convs", conv);

  const ta = el("textarea", { class: "canvas-text", spellcheck: "true", "aria-label": "Nội dung Canvas" });
  ta.value = cv.content;
  let t = 0;
  ta.addEventListener("input", () => { cv.content = ta.value; clearTimeout(t); t = setTimeout(save, 600); });

  const versions = el("select", { "aria-label": "Phiên bản" });
  const fillVersions = () => {
    versions.replaceChildren(el("option", { value: "", text: `Phiên bản (${cv.versions.length})` }),
      ...cv.versions.map((v, i) => el("option", { value: String(i), text: `${i + 1}. ${v.label} · ${new Date(v.at).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}` })).reverse());
  };
  versions.onchange = () => {
    const v = cv.versions[+versions.value];
    if (!v) return;
    pushVersion(conv, "Trước khi khôi phục");
    cv.content = ta.value = v.content;
    save();
    fillVersions();
    toast("Đã khôi phục phiên bản " + (+versions.value + 1));
  };
  fillVersions();

  const status = el("span", { class: "muted small canvas-status", role: "status" });
  const ask = el("input", { class: "field", placeholder: "Yêu cầu sửa (áp dụng cho đoạn đang chọn, hoặc cả bài)…", "aria-label": "Yêu cầu chỉnh sửa" });
  let busy = null;

  async function rewrite(instruction, label) {
    if (busy) return;
    if (!settings.model) return toast("Hãy chọn model");
    let [a, b] = [ta.selectionStart, ta.selectionEnd];
    if (a === b) [a, b] = [0, ta.value.length];
    const whole = a === 0 && b === ta.value.length;
    const part = ta.value.slice(a, b);
    if (!part.trim()) return toast("Canvas đang trống");
    busy = new AbortController();
    panel.classList.add("busy");
    status.textContent = whole ? "Đang viết lại…" : "Đang viết lại đoạn đã chọn…";
    try {
      const r = await complete({
        model: settings.model, stream: false, temperature: 0.4, signal: busy.signal,
        messages: [
          { role: "system", content: "Bạn là biên tập viên. Viết lại ĐOẠN CẦN SỬA theo yêu cầu. Chỉ trả về nội dung đã viết lại để thay thế trực tiếp đoạn đó: không giải thích, không lời dẫn, không bọc trong ```. Giữ định dạng (markdown/code) và ngôn ngữ, trừ khi yêu cầu nói khác." },
          { role: "user", content: (whole ? "" : `Toàn văn (để hiểu ngữ cảnh):\n"""\n${ta.value.slice(0, 20000)}\n"""\n\n`) + `Đoạn cần sửa:\n"""\n${part}\n"""\n\nYêu cầu: ${instruction}` },
        ],
      });
      const out = cleanRewrite(r.content);
      if (!out) throw new Error("Model không trả về nội dung");
      pushVersion(conv, "Trước: " + label);
      ta.value = ta.value.slice(0, a) + out + ta.value.slice(b);
      cv.content = ta.value;
      ta.focus();
      ta.setSelectionRange(a, a + out.length);
      await save();
      fillVersions();
      status.textContent = "Đã sửa · " + label;
    } catch (e) {
      status.textContent = e.name === "AbortError" ? "Đã dừng" : "Lỗi: " + e.message;
    } finally {
      busy = null;
      panel?.classList.remove("busy");
    }
  }

  const askForm = el("form", { class: "row canvas-ask" }, ask, el("button", { class: "btn primary", type: "submit", text: "Sửa" }));
  askForm.onsubmit = (e) => { e.preventDefault(); const q = ask.value.trim(); if (q) { rewrite(q, q.slice(0, 40)); ask.value = ""; } };

  panel = el("aside", { id: "canvasPanel", "aria-label": "Canvas" },
    el("div", { class: "art-head" },
      el("b", { class: "grow", text: "Canvas" }),
      versions,
      el("button", { class: "icon-btn", title: "Sao chép", "aria-label": "Sao chép", html: ICON.copy, onclick: () => copyText(ta.value) }),
      el("button", { class: "icon-btn", title: "Tải xuống", "aria-label": "Tải xuống", html: ICON.arrowDown, onclick: () => download(((conv.title || "canvas").replace(/[\\/:*?"<>|]/g, "_").slice(0, 50)) + ".md", ta.value, "text/markdown") }),
      el("button", { class: "icon-btn", title: "Gửi vào khung chat", "aria-label": "Gửi vào khung chat", text: "↩", onclick: () => { const i = $("#input"); i.value = ta.value; i.dispatchEvent(new Event("input")); i.focus(); } }),
      el("button", { class: "icon-btn", title: "Đóng", "aria-label": "Đóng", html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', onclick: closeCanvas })),
    el("div", { class: "chips canvas-quick" }, ...QUICK.map(([label, prompt]) => el("button", { class: "chip-btn", type: "button", text: label, onclick: () => rewrite(prompt, label) }))),
    ta,
    el("div", { class: "canvas-foot" }, status, askForm,
      el("button", { class: "btn ghost small canvas-stop", type: "button", text: "Dừng", onclick: () => busy?.abort() })));
  $("#app").append(panel);
  panelConv = conv;
  save();
  ta.focus();
  return panel;
}

function pushVersion(conv, label) {
  const cv = conv.canvas;
  if (cv.versions.at(-1)?.content === cv.content) return;
  cv.versions.push({ content: cv.content, at: Date.now(), label });
  if (cv.versions.length > MAX_VERSIONS) cv.versions.splice(0, cv.versions.length - MAX_VERSIONS);
}

document.addEventListener("convs-change", () => { if (panel && state.current !== panelConv) closeCanvas(); });
