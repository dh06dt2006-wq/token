// Small DOM / UI helpers shared by every module.
import { NATIVE, native } from "./native.js";

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
export const isMobile = () => matchMedia("(max-width: 860px)").matches;

/** el("button", {class: "x", onclick}, "text", childNode) */
export function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "html") e.innerHTML = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") Object.assign(e.style, v);
      else if (k in e && typeof v !== "string") e[k] = v;
      else e.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}

export const ICON = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-11"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M7 10v11H3V10zM7 10l4-8a3 3 0 0 1 3 3v4h6a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21H7"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M17 14V3h4v11zM17 14l-4 8a3 3 0 0 1-3-3v-4H4a2 2 0 0 1-2-2.3l1.4-8A2 2 0 0 1 5.4 3H17"/></svg>',
  speaker: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 17v5M9 3h6l-1 6 4 4H6l4-4z"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  brain: '<svg viewBox="0 0 24 24"><path d="M12 4a3 3 0 0 0-6 1 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1zM12 4a3 3 0 0 1 6 1 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>',
  arrowDown: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  tool: '<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>',
};

let toastTimer, toastEl;
export function toast(msg, ms = 2600) {
  // Keep our own reference: the element may sit inside a dialog that was closed and removed.
  const t = (toastEl ||= $("#toast"));
  // Modal <dialog>s sit in the top layer, so show the toast inside the topmost open one.
  const host = [...document.querySelectorAll("dialog[open]")].pop() || document.body;
  if (t.parentNode !== host) host.append(t);
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

export async function copyText(text, btn) {
  try {
    if (NATIVE) await native("copy", { text });
    else await navigator.clipboard.writeText(text);
  } catch {
    const ta = el("textarea", { style: { position: "fixed", opacity: "0" } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    document.execCommand("copy");
    ta.remove();
  }
  if (btn) {
    const old = btn.innerHTML;
    btn.innerHTML = ICON.check;
    setTimeout(() => (btn.innerHTML = old), 1200);
  } else toast("Đã sao chép");
}

/** Save a text file: share sheet / save panel in the native app, a download in the browser. */
export function download(filename, text, mime = "text/plain") {
  if (NATIVE) return native("export", { filename, text });
  const a = el("a", { download: filename });
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  // While a modal <dialog> is open the rest of the page is inert and the click would ignore
  // `download`, so put the link inside the top-most open dialog.
  ([...document.querySelectorAll("dialog[open]")].at(-1) || document.body).append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Open sheets, bottom to top. They are NOT opened with showModal(): in the macOS app (WKWebView)
// a modal <dialog> could leave the whole page frozen — no click, not even Esc, worked until the
// app was restarted. A plain open <dialog> over our own backdrop behaves the same everywhere.
const sheets = [];
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function onSheetKey(e) {
  const top = sheets.at(-1);
  if (!top) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    top.close();
  } else if (e.key === "Tab") {
    // Keep keyboard focus inside the top sheet.
    const f = [...top.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
    if (!f.length) return;
    const first = f[0], last = f.at(-1);
    if (!top.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}

/** Bottom sheet (mobile) / centered dialog (desktop) built on <dialog>. Returns the dialog. */
export function openSheet(title, body, { onClose, wide } = {}) {
  const d = el("dialog", { class: "sheet" + (wide ? " wide" : ""), "aria-modal": "true", "aria-label": title },
    el("div", { class: "sheet-grip" }),
    el("div", { class: "sheet-head" },
      el("h2", { text: title }),
      el("button", { class: "icon-btn", type: "button", "aria-label": "Đóng", html: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>', onclick: () => d.close() })),
    body);
  const backdrop = el("div", { class: "sheet-backdrop", onclick: () => d.close() });
  const z = 1000 + sheets.length * 2;
  backdrop.style.zIndex = z;
  d.style.zIndex = z + 1;
  const returnFocus = document.activeElement;

  // <form method="dialog">: close the sheet ourselves instead of relying on the browser's form
  // submission (WebKit may refuse it under the page's CSP form-action 'none'). Runs after the
  // form's own submit handlers; one that called preventDefault() keeps the sheet open.
  d.addEventListener("submit", (e) => {
    const form = e.target;
    if (form?.getAttribute?.("method")?.toLowerCase() !== "dialog") return;
    const keepOpen = e.defaultPrevented;
    e.preventDefault();
    if (!keepOpen && d.open) d.close(e.submitter?.value ?? "");
  });
  // Tidy up as soon as close() is called (the "close" event only comes a task later), so a sheet
  // opened right after this one closing is already the top one.
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    const i = sheets.indexOf(d);
    if (i >= 0) sheets.splice(i, 1);
    if (!sheets.length) {
      document.removeEventListener("keydown", onSheetKey, true);
      $("#app")?.removeAttribute("aria-hidden");
    }
    backdrop.remove();
    // Give focus back only if it was in this sheet (or got lost), never take it from a newer one.
    const a = document.activeElement;
    if (!a || a === document.body || d.contains(a)) {
      const top = sheets.at(-1);
      if (top) top.focus?.({ preventScroll: true });
      else if (returnFocus?.isConnected) returnFocus.focus?.({ preventScroll: true });
    }
  };
  const nativeClose = d.close.bind(d);
  d.close = (value) => { if (!d.open) return; cleanup(); nativeClose(value); };
  d.addEventListener("close", () => {
    cleanup();
    d.remove();
    onClose?.();
  });

  if (!sheets.length) {
    document.addEventListener("keydown", onSheetKey, true);
    $("#app")?.setAttribute("aria-hidden", "true");
  }
  sheets.push(d);
  document.body.append(backdrop, d);
  d.show();
  // Same first focus a modal dialog would get: the first focusable control (often the ✕).
  const first = [...d.querySelectorAll("[autofocus]"), ...d.querySelectorAll(FOCUSABLE)][0];
  (first || d).focus?.({ preventScroll: true });
  return d;
}

/** Action menu: [{label, icon, danger, onClick}] */
export function actionMenu(title, items) {
  const list = el("div", { class: "menu-list" });
  const d = openSheet(title, list);
  for (const it of items.filter(Boolean)) {
    list.append(el("button", {
      type: "button",
      class: "menu-item" + (it.danger ? " danger" : "") + (it.checked ? " checked" : ""),
      html: (it.icon || "") + `<span>${escapeAttr(it.label)}</span>`,
      onclick: async () => {
        d.close();
        try { await it.onClick(); }
        catch (e) { console.error(e); toast("Lỗi: " + (e?.message || e)); }
      },
    }));
  }
  return d;
}

/** Promise-based text prompt in a sheet. Resolves to string or null. */
export function promptText(title, value = "", { multiline = false, placeholder = "", ok = "Lưu" } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const input = multiline
      ? el("textarea", { class: "field", rows: 6, placeholder })
      : el("input", { class: "field", placeholder });
    input.value = value;
    const form = el("form", { method: "dialog", class: "stack" }, input,
      el("div", { class: "row end" }, el("button", { class: "btn primary", type: "submit", text: ok })));
    const d = openSheet(title, form, { onClose: () => !done && resolve(null) });
    form.addEventListener("submit", () => { done = true; resolve(input.value.trim()); });
    setTimeout(() => input.focus(), 50);
    if (d && !multiline) input.select();
  });
}

export function escapeAttr(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const loaded = {};
export function loadScript(src) {
  return (loaded[src] ||= new Promise((res, rej) => {
    const s = el("script", { src });
    s.onload = res;
    s.onerror = () => { delete loaded[src]; rej(new Error("Không tải được " + src)); };
    document.head.append(s);
  }));
}
export function loadCss(href, media) {
  if (loaded[href]) return;
  loaded[href] = true;
  document.head.append(el("link", { rel: "stylesheet", href, media }));
}

export function fmtTime(ts, withDate) {
  const d = new Date(ts);
  const sameDay = new Date().toDateString() === d.toDateString();
  const t = d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
  return sameDay && !withDate ? t : `${t} ${d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" })}`;
}
export const estimateTokens = (s) => Math.ceil((s || "").length / 3.5);
export const fmtNum = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
