// FPT Chat — a Claude-style chat PWA for OpenAI-compatible APIs (FPT AI Marketplace).
import { renderMarkdown, escapeHtml } from "./markdown.js";

const DEFAULT_BASE = "https://token-api.fpt.ai/v1";
// Running inside the native iOS/macOS app (apple/): pages are served from fptchat:// and
// API calls go through the Swift side, so CORS does not apply.
const NATIVE = location.protocol === "fptchat:";
const nativeCall = (msg) => window.webkit.messageHandlers.native.postMessage(msg);
const LS = { settings: "fptchat.settings", convs: "fptchat.convs", models: "fptchat.models" };

const $ = (s) => document.querySelector(s);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const ICON = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-11"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
};

// ---------------- State ----------------
const settings = Object.assign(
  { apiKey: "", baseUrl: DEFAULT_BASE, system: "", temperature: 0.7, maxTokens: "", enterToSend: false, model: "" },
  JSON.parse(localStorage.getItem(LS.settings) || "{}")
);
let convs = JSON.parse(localStorage.getItem(LS.convs) || "[]");
let models = JSON.parse(localStorage.getItem(LS.models) || "[]");
let current = null; // current conversation object
let pendingImages = []; // data URLs
let controller = null; // AbortController while streaming

const saveSettings = () => localStorage.setItem(LS.settings, JSON.stringify(settings));
function saveConvs() {
  try {
    localStorage.setItem(LS.convs, JSON.stringify(convs));
  } catch (e) {
    toast("Bộ nhớ đầy — hãy xoá bớt các cuộc trò chuyện cũ (nhất là có ảnh).");
  }
}

// ---------------- UI helpers ----------------
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}
const isMobile = () => matchMedia("(max-width: 860px)").matches;
function openSidebar(open) {
  $("#app").classList.toggle("sb-open", open);
  $("#scrim").hidden = !open;
}
function scrollToBottom(force) {
  const c = $("#chat");
  const near = c.scrollHeight - c.scrollTop - c.clientHeight < 160;
  if (force || near) c.scrollTop = c.scrollHeight;
}
async function copyText(text, btn) {
  try {
    if (NATIVE) await nativeCall({ action: "copy", text });
    else await navigator.clipboard.writeText(text);
  } catch {
    const ta = el("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  if (btn) {
    const old = btn.innerHTML;
    btn.innerHTML = ICON.check;
    setTimeout(() => (btn.innerHTML = old), 1200);
  } else toast("Đã sao chép");
}
function setGreeting() {
  const h = new Date().getHours();
  $("#greeting").textContent = h < 11 ? "Chào buổi sáng" : h < 14 ? "Chào buổi trưa" : h < 18 ? "Chào buổi chiều" : "Chào buổi tối";
}

// ---------------- Models ----------------
function updateModelLabels() {
  $("#modelName").textContent = settings.model || "Chọn model";
  $("#modelChip").textContent = settings.model || "";
}
async function fetchModels(showToast) {
  if (!settings.apiKey) return;
  try {
    const r = await apiFetch("/models", { headers: { Authorization: `Bearer ${settings.apiKey}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const list = (j.data || j.models || []).map((m) => (typeof m === "string" ? m : m.id)).filter(Boolean).sort();
    if (list.length) {
      models = list;
      localStorage.setItem(LS.models, JSON.stringify(models));
      if (!settings.model) {
        settings.model = models[0];
        saveSettings();
      }
      updateModelLabels();
      renderModelList();
      if (showToast) toast(`Đã tải ${models.length} model`);
    }
  } catch (e) {
    if (showToast) toast("Không tải được danh sách model: " + e.message);
  }
}
function renderModelList() {
  const q = $("#modelFilter").value.toLowerCase();
  const box = $("#modelList");
  box.innerHTML = "";
  const list = models.filter((m) => m.toLowerCase().includes(q));
  if (!list.length) {
    box.append(el("p", "muted", models.length ? "Không có model khớp." : "Chưa có danh sách model. Nhập API key trong Cài đặt rồi bấm “Tải lại”, hoặc gõ tên model bên dưới."));
  }
  for (const m of list) {
    const b = el("button", "model-opt" + (m === settings.model ? " sel" : ""));
    b.textContent = m;
    b.onclick = () => selectModel(m);
    box.append(b);
  }
}
function selectModel(m) {
  settings.model = m;
  saveSettings();
  if (current) current.model = m;
  updateModelLabels();
  $("#modelSheet").close();
}

// ---------------- Conversations ----------------
function renderConvList() {
  const q = $("#search").value.toLowerCase();
  const nav = $("#convList");
  nav.innerHTML = "";
  const list = convs
    .slice()
    .sort((a, b) => b.updated - a.updated)
    .filter((c) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => (m.content || "").toLowerCase().includes(q)));
  for (const c of list) {
    const row = el("div", "conv" + (current && current.id === c.id ? " active" : ""));
    const a = el("a");
    a.href = "#" + c.id;
    a.textContent = c.title || "Cuộc trò chuyện mới";
    a.onclick = (e) => {
      e.preventDefault();
      openConv(c.id);
      if (isMobile()) openSidebar(false);
    };
    const del = el("button", "icon-btn", ICON.trash);
    del.setAttribute("aria-label", "Xoá");
    del.onclick = () => {
      if (!confirm(`Xoá “${c.title}”?`)) return;
      convs = convs.filter((x) => x.id !== c.id);
      saveConvs();
      if (current && current.id === c.id) newChat();
      renderConvList();
    };
    row.append(a, del);
    nav.append(row);
  }
}
function newChat() {
  if (controller) controller.abort();
  current = null;
  pendingImages = [];
  renderAttachments();
  renderMessages();
  renderConvList();
  history.replaceState(null, "", location.pathname);
  if (!isMobile()) $("#input").focus();
}
function openConv(id) {
  if (controller) controller.abort();
  current = convs.find((c) => c.id === id) || null;
  if (current && current.model) {
    settings.model = current.model;
    updateModelLabels();
  }
  renderMessages();
  renderConvList();
  scrollToBottom(true);
}

// ---------------- Rendering messages ----------------
function splitThinking(text) {
  // Handles <think>…</think> blocks emitted inline by reasoning models.
  const m = text.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (!m) return { think: "", answer: text, thinkingOpen: false };
  return { think: m[1].trim(), answer: text.slice(m[0].length).trimStart(), thinkingOpen: !m[2] };
}
function fillAssistant(node, msg, streaming) {
  const content = node.querySelector(".content");
  const { think: inlineThink, answer, thinkingOpen } = splitThinking(msg.content || "");
  const think = [msg.reasoning, inlineThink].filter(Boolean).join("\n");
  let html = "";
  if (think) {
    const still = streaming && (thinkingOpen || !answer);
    html += `<details class="thinking"${still ? " open" : ""}><summary>${still ? "Đang suy nghĩ…" : "Đã suy nghĩ"}</summary><div class="think-body">${escapeHtml(think)}</div></details>`;
  }
  html += renderMarkdown(answer);
  if (msg.error) html += `<div class="err">${escapeHtml(msg.error)}</div>`;
  content.innerHTML = html;
  content.classList.toggle("cursor", !!streaming);
  const tb = content.querySelector(".think-body");
  if (tb && streaming) tb.scrollTop = tb.scrollHeight;
}
function messageNode(msg, idx) {
  const node = el("div", "msg " + msg.role);
  if (msg.role === "user") {
    if (msg.images && msg.images.length) {
      const imgs = el("div", "imgs");
      for (const src of msg.images) {
        const i = el("img");
        i.src = src;
        i.alt = "Ảnh đính kèm";
        imgs.append(i);
      }
      node.append(imgs);
    }
    const b = el("div", "bubble");
    b.textContent = msg.content;
    node.append(b);
    const acts = el("div", "actions");
    const cp = el("button", "icon-btn", ICON.copy);
    cp.title = "Sao chép";
    cp.onclick = () => copyText(msg.content, cp);
    const ed = el("button", "icon-btn", ICON.edit);
    ed.title = "Sửa";
    ed.onclick = () => editMessage(idx);
    acts.append(cp, ed);
    node.append(acts);
  } else {
    node.append(el("div", "content"));
    fillAssistant(node, msg, false);
    const acts = el("div", "actions");
    const cp = el("button", "icon-btn", ICON.copy);
    cp.title = "Sao chép";
    cp.onclick = () => copyText(splitThinking(msg.content || "").answer, cp);
    acts.append(cp);
    if (idx === current.messages.length - 1) {
      const rt = el("button", "icon-btn", ICON.retry);
      rt.title = "Tạo lại";
      rt.onclick = regenerate;
      acts.append(rt);
    }
    if (msg.model || msg.usage) {
      const meta = el("span", "meta");
      meta.textContent = [msg.model, msg.usage ? `${msg.usage.total_tokens ?? "?"} tokens` : ""].filter(Boolean).join(" · ");
      acts.append(meta);
    }
    node.append(acts);
  }
  return node;
}
function renderMessages() {
  const box = $("#messages");
  box.innerHTML = "";
  const empty = !current || !current.messages.length;
  $("#welcome").hidden = !empty;
  if (empty) return;
  current.messages.forEach((m, i) => box.append(messageNode(m, i)));
}
function enhanceCodeCopy(e) {
  const btn = e.target.closest(".cb-copy");
  if (!btn) return;
  const code = btn.closest(".codeblock").querySelector("code").textContent;
  copyText(code).then(() => {
    btn.textContent = "Đã chép";
    setTimeout(() => (btn.textContent = "Sao chép"), 1200);
  });
}

// ---------------- API ----------------
function apiUrl(path) {
  return (settings.baseUrl || DEFAULT_BASE).replace(/\/+$/, "") + path;
}
async function apiFetch(path, opts = {}) {
  if (!NATIVE) return fetch(apiUrl(path), opts);
  const { body, ...rest } = opts;
  let url = "/__proxy__?u=" + encodeURIComponent(apiUrl(path));
  if (body != null) url += "&b=" + encodeURIComponent(await nativeCall({ action: "stashBody", body }));
  return fetch(url, rest);
}
function buildPayloadMessages(msgs) {
  const out = [];
  if (settings.system.trim()) out.push({ role: "system", content: settings.system.trim() });
  for (const m of msgs) {
    if (m.role === "assistant") {
      if (m.error && !m.content) continue;
      out.push({ role: "assistant", content: splitThinking(m.content || "").answer });
    } else if (m.images && m.images.length) {
      out.push({
        role: "user",
        content: [{ type: "text", text: m.content || "" }, ...m.images.map((url) => ({ type: "image_url", image_url: { url } }))],
      });
    } else out.push({ role: "user", content: m.content });
  }
  return out;
}

async function streamCompletion(asstMsg, node) {
  const body = {
    model: settings.model,
    messages: buildPayloadMessages(current.messages.slice(0, -1)),
    stream: true,
    temperature: Number(settings.temperature),
  };
  if (settings.maxTokens) body.max_tokens = Number(settings.maxTokens);

  controller = new AbortController();
  setStreaming(true);
  let raf = 0;
  const paint = () => {
    raf = 0;
    fillAssistant(node, asstMsg, true);
    scrollToBottom();
  };
  const schedule = () => raf || (raf = requestAnimationFrame(paint));

  try {
    const res = await apiFetch("/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = await res.text();
      try {
        const j = JSON.parse(detail);
        detail = j.error?.message || j.message || j.detail || detail;
      } catch {}
      throw new Error(`Lỗi ${res.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
    }
    const ctype = res.headers.get("content-type") || "";
    if (!ctype.includes("event-stream") || !res.body) {
      // Server ignored stream:true — handle a normal JSON response.
      const j = await res.json();
      const msg = j.choices?.[0]?.message || {};
      asstMsg.content = msg.content || "";
      asstMsg.reasoning = msg.reasoning_content || msg.reasoning || "";
      asstMsg.usage = j.usage;
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      outer: while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") break outer;
          let j;
          try {
            j = JSON.parse(data);
          } catch {
            continue;
          }
          if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
          const d = j.choices?.[0]?.delta || {};
          if (d.reasoning_content) asstMsg.reasoning = (asstMsg.reasoning || "") + d.reasoning_content;
          else if (d.reasoning) asstMsg.reasoning = (asstMsg.reasoning || "") + d.reasoning;
          if (d.content) asstMsg.content += d.content;
          if (j.usage) asstMsg.usage = j.usage;
          schedule();
        }
      }
    }
  } catch (e) {
    if (e.name !== "AbortError") {
      let m = e.message || String(e);
      if (e instanceof TypeError) {
        m = "Không kết nối được tới API (" + m + ").\nCó thể do mạng, sai Base URL, hoặc trình duyệt chặn CORS — xem mục Proxy trong README.";
        if (NATIVE) m = "Không kết nối được tới API (" + m + ").\nKiểm tra mạng và Base URL trong Cài đặt.";
      }
      asstMsg.error = m;
    }
  } finally {
    if (raf) cancelAnimationFrame(raf);
    controller = null;
    setStreaming(false);
    asstMsg.model = settings.model;
    current.updated = Date.now();
    saveConvs();
    renderMessages();
    renderConvList();
    scrollToBottom();
  }
}

function setStreaming(on) {
  const b = $("#sendBtn");
  b.classList.toggle("stop", on);
  b.setAttribute("aria-label", on ? "Dừng" : "Gửi");
  updateSendState();
}
function updateSendState() {
  $("#sendBtn").disabled = !controller && !$("#input").value.trim() && !pendingImages.length;
}

// ---------------- Send / edit / regenerate ----------------
async function send(text) {
  text = (text ?? $("#input").value).trim();
  if (!text && !pendingImages.length) return;
  if (!settings.apiKey) {
    toast("Hãy nhập API key trước");
    openSettings();
    return;
  }
  if (!settings.model) {
    toast("Hãy chọn model");
    openModelSheet();
    return;
  }
  if (!current) {
    current = { id: uid(), title: text.slice(0, 60) || "Ảnh", model: settings.model, messages: [], updated: Date.now() };
    convs.push(current);
  }
  current.messages.push({ role: "user", content: text, images: pendingImages.length ? pendingImages : undefined });
  pendingImages = [];
  renderAttachments();
  $("#input").value = "";
  autoGrow();
  await runAssistant();
}
async function runAssistant() {
  const asst = { role: "assistant", content: "" };
  current.messages.push(asst);
  current.model = settings.model;
  saveConvs();
  renderMessages();
  renderConvList();
  const node = $("#messages").lastElementChild;
  fillAssistant(node, asst, true);
  node.querySelector(".actions").hidden = true;
  scrollToBottom(true);
  await streamCompletion(asst, node);
}
function regenerate() {
  if (controller || !current) return;
  const last = current.messages[current.messages.length - 1];
  if (last && last.role === "assistant") current.messages.pop();
  runAssistant();
}
function editMessage(idx) {
  if (controller) return;
  const m = current.messages[idx];
  if (current.messages.length - idx > 1 && !confirm("Sửa tin nhắn này sẽ xoá các tin nhắn phía sau. Tiếp tục?")) return;
  current.messages.splice(idx);
  pendingImages = m.images || [];
  renderAttachments();
  $("#input").value = m.content;
  autoGrow();
  saveConvs();
  renderMessages();
  $("#input").focus();
}

// ---------------- Attachments ----------------
function resizeImage(file, max = 1280) {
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
function renderAttachments() {
  const box = $("#attachments");
  box.innerHTML = "";
  box.hidden = !pendingImages.length;
  pendingImages.forEach((src, i) => {
    const a = el("div", "att");
    const img = el("img");
    img.src = src;
    const x = el("button", null, "×");
    x.setAttribute("aria-label", "Bỏ ảnh");
    x.onclick = () => {
      pendingImages.splice(i, 1);
      renderAttachments();
    };
    a.append(img, x);
    box.append(a);
  });
  updateSendState();
}

// ---------------- Composer ----------------
function autoGrow() {
  const t = $("#input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + "px";
  updateSendState();
}

// ---------------- Settings ----------------
function openSettings() {
  $("#sKey").value = settings.apiKey;
  $("#sBase").value = settings.baseUrl;
  $("#sSystem").value = settings.system;
  $("#sTemp").value = settings.temperature;
  $("#tempOut").textContent = settings.temperature;
  $("#sMax").value = settings.maxTokens;
  $("#sEnter").checked = settings.enterToSend;
  $("#testResult").textContent = "";
  if (isMobile()) openSidebar(false);
  $("#settingsSheet").showModal();
}
function readSettingsForm() {
  settings.apiKey = $("#sKey").value.trim();
  settings.baseUrl = $("#sBase").value.trim() || DEFAULT_BASE;
  settings.system = $("#sSystem").value;
  settings.temperature = Number($("#sTemp").value);
  settings.maxTokens = $("#sMax").value;
  settings.enterToSend = $("#sEnter").checked;
}
function openModelSheet() {
  $("#modelFilter").value = "";
  $("#customModel").value = "";
  renderModelList();
  $("#modelSheet").showModal();
  if (!models.length) fetchModels(true);
}
// Close <dialog> when tapping the backdrop
for (const d of document.querySelectorAll("dialog")) {
  d.addEventListener("click", (e) => {
    if (e.target === d) {
      const r = d.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) d.close();
    }
  });
}

// ---------------- Wire up ----------------
$("#openSidebar").onclick = () => openSidebar(true);
$("#closeSidebar").onclick = () => openSidebar(false);
$("#scrim").onclick = () => openSidebar(false);
$("#newChat").onclick = newChat;
$("#newChatSb").onclick = () => {
  newChat();
  if (isMobile()) openSidebar(false);
};
$("#search").oninput = renderConvList;
$("#openSettings").onclick = openSettings;
$("#modelBtn").onclick = openModelSheet;
$("#modelFilter").oninput = renderModelList;
$("#reloadModels").onclick = () => fetchModels(true);
$("#useCustomModel").onclick = () => {
  const v = $("#customModel").value.trim();
  if (v) selectModel(v);
};
$("#messages").addEventListener("click", enhanceCodeCopy);
document.querySelectorAll(".suggestions button").forEach((b) => (b.onclick = () => send(b.dataset.p)));

const input = $("#input");
input.addEventListener("input", autoGrow);
input.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  if (settings.enterToSend || (!isMobile() && (e.metaKey || e.ctrlKey))) {
    e.preventDefault();
    if (!controller) send();
  }
});
$("#sendBtn").onclick = () => (controller ? controller.abort() : send());
$("#fileInput").onchange = async (e) => {
  for (const f of e.target.files) {
    try {
      pendingImages.push(await resizeImage(f));
    } catch {
      toast("Không đọc được ảnh " + f.name);
    }
  }
  e.target.value = "";
  renderAttachments();
};

$("#toggleKey").onclick = () => {
  const k = $("#sKey");
  k.type = k.type === "password" ? "text" : "password";
  $("#toggleKey").textContent = k.type === "password" ? "Hiện" : "Ẩn";
};
$("#sTemp").oninput = (e) => ($("#tempOut").textContent = e.target.value);
$("#settingsForm").onsubmit = () => {
  const keyChanged = $("#sKey").value.trim() !== settings.apiKey || $("#sBase").value.trim() !== settings.baseUrl;
  readSettingsForm();
  saveSettings();
  toast("Đã lưu cài đặt");
  if (keyChanged) fetchModels(false);
};
$("#testConn").onclick = async () => {
  readSettingsForm();
  const out = $("#testResult");
  out.textContent = "Đang kiểm tra…";
  try {
    const r = await apiFetch("/models", { headers: { Authorization: `Bearer ${settings.apiKey}` } });
    out.textContent = r.ok ? `✅ Kết nối OK (HTTP ${r.status})` : `⚠️ HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`;
    if (r.ok) {
      saveSettings();
      fetchModels(true);
    }
  } catch (e) {
    out.textContent = "❌ " + e.message + (NATIVE ? " — kiểm tra mạng và Base URL." : " — có thể do CORS, hãy dùng proxy (xem README).");
  }
};
$("#exportData").onclick = () => {
  const filename = `fpt-chat-${new Date().toISOString().slice(0, 10)}.json`;
  if (NATIVE) return nativeCall({ action: "export", filename, text: JSON.stringify({ convs }, null, 2) });
  const blob = new Blob([JSON.stringify({ convs }, null, 2)], { type: "application/json" });
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$("#clearAll").onclick = () => {
  if (!confirm("Xoá toàn bộ lịch sử trò chuyện?")) return;
  convs = [];
  saveConvs();
  newChat();
  $("#settingsSheet").close();
};

// ---------------- Boot ----------------
setGreeting();
updateModelLabels();
const hashId = location.hash.slice(1);
if (hashId && convs.some((c) => c.id === hashId)) openConv(hashId);
else newChat();
if (!settings.apiKey) setTimeout(openSettings, 300);
else if (!models.length) fetchModels(false);

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
