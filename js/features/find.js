// Find in the open conversation (Ctrl/⌘+F): highlights matches with <mark> using text nodes only
// (no innerHTML), with next/previous and a counter. Closed thinking/tool blocks are searched too.
import { $, el } from "../ui.js";

let bar = null;
let hits = [];
let cur = -1;

const fold = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

function clear() {
  for (const m of document.querySelectorAll("#messages mark.find-hit")) {
    const p = m.parentNode;
    m.replaceWith(document.createTextNode(m.textContent));
    p.normalize();
  }
  hits = [];
  cur = -1;
}

/** Highlight every match of `q` (accent-insensitive when the query has no accents). */
export function highlight(q) {
  clear();
  q = q.trim();
  if (!q) return 0;
  const plain = fold(q) === q.toLowerCase();
  const norm = (s) => (plain ? fold(s) : s.toLowerCase());
  const needle = norm(q);
  const root = $("#messages");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest("button, .actions, .meta, script, style, .katex-mathml") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue;
    // fold() keeps one char per char for Vietnamese (NFD marks are removed after decomposing a
    // precomposed char, so compare char by char on the NFC string).
    const hay = plain ? [...text].map((c) => fold(c) || c).join("") : text.toLowerCase();
    if (hay.length !== text.length) continue;
    let i = hay.indexOf(needle);
    if (i < 0) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    while (i >= 0) {
      frag.append(text.slice(last, i));
      const m = el("mark", { class: "find-hit", text: text.slice(i, i + needle.length) });
      frag.append(m);
      hits.push(m);
      last = i + needle.length;
      i = hay.indexOf(needle, last);
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
  return hits.length;
}

function go(dir) {
  if (!hits.length) return update();
  hits[cur]?.classList.remove("cur");
  cur = (cur + dir + hits.length) % hits.length;
  const m = hits[cur];
  m.classList.add("cur");
  for (let d = m.closest("details"); d; d = d.parentElement.closest("details")) d.open = true;
  m.scrollIntoView({ block: "center", behavior: "smooth" });
  update();
}

function update() {
  if (!bar) return;
  const q = bar.querySelector("input").value.trim();
  bar.querySelector(".find-count").textContent = !q ? "" : hits.length ? `${cur + 1}/${hits.length}` : "Không có";
}

export function closeFind() {
  clear();
  bar?.remove();
  bar = null;
  document.removeEventListener("convs-change", rerun);
}

function rerun() {
  if (!bar) return;
  // the conversation was re-rendered: marks are gone, search again
  setTimeout(() => { if (bar) { highlight(bar.querySelector("input").value); cur = -1; go(1); } }, 0);
}

export function openFind() {
  if (bar) { bar.querySelector("input").select(); return; }
  const input = el("input", { type: "search", class: "field", placeholder: "Tìm trong cuộc trò chuyện…", "aria-label": "Tìm trong cuộc trò chuyện" });
  let t = 0;
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { highlight(input.value); go(1); }, 120); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); closeFind(); }
  });
  bar = el("div", { class: "find-bar", role: "search" },
    input,
    el("span", { class: "find-count muted small", "aria-live": "polite" }),
    el("button", { class: "icon-btn", "aria-label": "Kết quả trước", title: "Trước (Shift+Enter)", text: "↑", onclick: () => go(-1) }),
    el("button", { class: "icon-btn", "aria-label": "Kết quả sau", title: "Sau (Enter)", text: "↓", onclick: () => go(1) }),
    el("button", { class: "icon-btn", "aria-label": "Đóng tìm kiếm", html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', onclick: closeFind }));
  $("#topbar").after(bar);
  document.addEventListener("convs-change", rerun);
  input.focus();
}
