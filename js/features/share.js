// Share a conversation as one self-contained HTML page (no scripts; a CSP inside the file forbids
// them anyway), or as plain text. Only the visible branch is exported.
import { pathOf } from "../tree.js";
import { splitThinking } from "../agent.js";
import { renderMarkdown, escapeHtml, toPlainText } from "../markdown.js";
import { el, openSheet, copyText, download, toast } from "../ui.js";

const CSS = `
:root{--bg:#F5F4EE;--surface:#fff;--text:#1F1E1D;--muted:#73726C;--border:#E3E0D6;--accent:#C2603F;--bubble:#EBE8DE;--code:#F0EEE6}
@media (prefers-color-scheme:dark){:root{--bg:#262624;--surface:#30302E;--text:#F2F0E8;--muted:#A6A39A;--border:#3E3E3A;--accent:#E6957A;--bubble:#3A3936;--code:#1E1D1C}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 "Iowan Old Style",Palatino,Georgia,serif}
main{max-width:760px;margin:0 auto;padding:32px 20px 64px}
header{border-bottom:1px solid var(--border);margin-bottom:24px}h1{font-size:26px;margin:0 0 4px}header p{color:var(--muted);font:13px system-ui,sans-serif;margin:0 0 16px}
.msg{margin:0 0 22px}.who{font:600 12.5px system-ui,sans-serif;color:var(--muted);margin-bottom:4px}
.user .body{background:var(--bubble);border-radius:16px;padding:10px 14px;white-space:pre-wrap;font-family:system-ui,sans-serif;font-size:15px}
.files{font:13px system-ui,sans-serif;color:var(--muted)}
pre{background:var(--code);border-radius:10px;padding:12px;overflow:auto;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace}
code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.9em}
table{border-collapse:collapse;display:block;overflow-x:auto;font:14px system-ui,sans-serif}td,th{border:1px solid var(--border);padding:6px 10px}
blockquote{border-left:3px solid var(--border);margin:0;padding-left:14px;color:var(--muted)}a{color:var(--accent)}img{max-width:100%;border-radius:10px}
details{border:1px solid var(--border);border-radius:10px;padding:6px 10px;margin:0 0 10px;font:14px system-ui,sans-serif;color:var(--muted)}
.sources{font:13px system-ui,sans-serif;display:flex;flex-direction:column;gap:4px;margin-top:8px}.sources b{color:var(--muted)}
footer{color:var(--muted);font:12px system-ui,sans-serif;border-top:1px solid var(--border);padding-top:12px}
.cb-head{font:12px system-ui,sans-serif;color:var(--muted)}`;

/** Rendered (escaped) HTML for one message, with the app's buttons removed. */
function messageHtml(n, { thinking, files }) {
  if (n.role === "user") {
    const att = files && n.files?.length ? `<div class="files">📎 ${n.files.map((f) => escapeHtml(f.name)).join(", ")}</div>` : "";
    return `<section class="msg user"><div class="who">Bạn</div><div class="body">${escapeHtml(n.content || "")}</div>${att}</section>`;
  }
  const { think, answer } = splitThinking(n.content);
  let html = "";
  const reasoning = [n.reasoning, think].filter(Boolean).join("\n");
  if (thinking && reasoning) html += `<details><summary>Suy nghĩ</summary><pre>${escapeHtml(reasoning)}</pre></details>`;
  html += renderMarkdown(answer);
  if (n.images?.length) html += n.images.filter((u) => /^data:image\/(png|jpe?g|gif|webp);base64,[\w+/=]+$/.test(u)).map((u) => `<img src="${escapeHtml(u)}" alt="Ảnh">`).join("");
  if (n.sources?.length) html += `<div class="sources"><b>Nguồn</b>${n.sources.map((s) => `<a href="${escapeHtml(s.url)}" rel="noopener noreferrer">[${s.n}] ${escapeHtml(s.title || s.url)}</a>`).join("")}</div>`;
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  doc.querySelectorAll("button, script, iframe, object, embed, form, input").forEach((x) => x.remove());
  doc.querySelectorAll("*").forEach((x) => [...x.attributes].forEach((a) => /^on/i.test(a.name) && x.removeAttribute(a.name)));
  doc.querySelectorAll("a[href]").forEach((a) => { if (!/^https?:/i.test(a.getAttribute("href"))) a.removeAttribute("href"); });
  return `<section class="msg assistant"><div class="who">${escapeHtml(n.model || "Trợ lý")}</div><div class="body">${doc.body.firstElementChild.innerHTML}</div></section>`;
}

export function conversationHtml(conv, { thinking = false, files = true } = {}) {
  const msgs = pathOf(conv).filter((n) => n.content || n.images?.length).map((n) => messageHtml(n, { thinking, files })).join("\n");
  const when = new Date(conv.updated || Date.now()).toLocaleString("vi-VN");
  return `<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(conv.title || "Cuộc trò chuyện")}</title><style>${CSS}</style></head>
<body><main><header><h1>${escapeHtml(conv.title || "Cuộc trò chuyện")}</h1><p>${escapeHtml(when)}</p></header>
${msgs}
<footer>Xuất từ FPT Chat · ${escapeHtml(when)}</footer></main></body></html>`;
}

export function conversationText(conv) {
  return pathOf(conv).filter((n) => n.content).map((n) =>
    (n.role === "user" ? "Bạn: " + n.content : (n.model || "Trợ lý") + ": " + toPlainText(splitThinking(n.content).answer))).join("\n\n");
}

/** File name from a title: letters, digits, spaces and - _ . ( ) only. */
export const safeName = (t) => (t || "").normalize("NFC").replace(/[^\p{L}\p{N} ._()-]+/gu, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 60).trim() || "cuoc-tro-chuyen";

export function openShare(conv) {
  const thinking = el("input", { type: "checkbox" });
  const files = el("input", { type: "checkbox", checked: true });
  const sensitive = conv.workspaceId || pathOf(conv).some((n) => n.files?.length || n.outFiles?.length);
  const d = openSheet("Chia sẻ cuộc trò chuyện", el("div", { class: "stack" },
    el("p", { class: "muted small", text: "Tạo một trang HTML độc lập (không chứa script) gồm nhánh hội thoại đang hiển thị. Gửi file này cho người khác hoặc đăng lên bất kỳ đâu." }),
    sensitive ? el("p", { class: "err small", text: "⚠️ Cuộc trò chuyện này có tệp đính kèm hoặc dữ liệu từ thư mục làm việc. Hãy kiểm tra lại nội dung trước khi gửi cho người khác." }) : null,
    el("label", { class: "check" }, thinking, el("span", { text: "Kèm phần suy nghĩ của model" })),
    el("label", { class: "check" }, files, el("span", { text: "Kèm tên tệp đính kèm" })),
    el("div", { class: "row end wrap" },
      el("button", { class: "btn ghost", text: "Sao chép văn bản", onclick: async () => { await copyText(conversationText(conv)); toast("Đã sao chép"); } }),
      el("button", { class: "btn primary", text: "Tải trang HTML", onclick: () => {
        download(safeName(conv.title) + ".html", conversationHtml(conv, { thinking: thinking.checked, files: files.checked }), "text/html");
        d.close();
      } }))));
}
