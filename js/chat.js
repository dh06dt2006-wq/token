// The conversation view: rendering, sending, streaming, branches, compare, continue.
import { settings, state, saveSettings } from "./state.js";
import { put, findConv, findProject } from "./store.js";
import { pathOf, addNode, select, siblingsOf, switchBranch, lastNode, newConv } from "./tree.js";
import { complete } from "./api.js";
import { generate, buildMessages, splitThinking } from "./agent.js";
import { renderMarkdown, escapeHtml } from "./markdown.js";
import { $, el, ICON, uid, toast, copyText, isMobile, actionMenu, promptText, fmtTime, fmtNum, estimateTokens, download } from "./ui.js";
import { haptic, NATIVE, native } from "./native.js";
import { addFiles, renderAttachments, fileChip } from "./features/files.js";
import { openArtifact } from "./features/artifacts.js";
import { speak, toggleDictation, dictationAvailable } from "./features/voice.js";
import { addMemory } from "./features/memory.js";
import { openStyleMenu, updateStyleChip } from "./features/styles.js";
import { initSlashMenu } from "./features/prompts.js";
import { generateImage } from "./api.js";
import { openTaskEditor } from "./features/scheduler.js";
import { openModelSheet, updateModelLabels, visibleModels } from "./models.js";
import { findWorkspace } from "./features/workspace.js";
import { REMOTE } from "./remote-env.js";
import { modelLabel } from "./providers.js";
import { holdAwake, notifyIfHidden } from "./features/background.js";

const els = new Map(); // node id -> message element (for streaming repaints)
const emit = (name) => document.dispatchEvent(new Event(name));

// ---------------- open / new ----------------

export function newChat() {
  state.current = null;
  state.pendingImages = [];
  state.pendingFiles = [];
  renderAttachments();
  renderMessages();
  emit("convs-change");
  history.replaceState(null, "", location.pathname);
  if (!isMobile()) $("#input").focus();
}

export function openConv(id) {
  const conv = findConv(id);
  if (!conv) return newChat();
  state.current = conv;
  if (conv.unread) { conv.unread = false; put("convs", conv); }
  if (conv.model && conv.model !== settings.model && !conv.taskId) {
    settings.model = conv.model;
    saveSettings();
    updateModelLabels();
  }
  history.replaceState(null, "", "#" + conv.id);
  renderMessages();
  emit("convs-change");
  scrollToBottom(true);
}

function ensureConv(text) {
  if (state.current) return state.current;
  const project = findProject(state.projectId);
  const conv = newConv({ title: (text || "Cuộc trò chuyện mới").slice(0, 60), projectId: project?.id || null, model: settings.model, workspaceId: findWorkspace(settings.workspaceId)?.id || null, skills: [...(settings.skills || [])] });
  put("convs", conv);
  state.current = conv;
  history.replaceState(null, "", "#" + conv.id);
  return conv;
}

// ---------------- rendering ----------------

function scrollToBottom(force) {
  const c = $("#chat");
  const near = c.scrollHeight - c.scrollTop - c.clientHeight < 160;
  if (force || near) c.scrollTop = c.scrollHeight;
}

function welcome() {
  const p = findProject(state.projectId);
  $("#welcome").hidden = false;
  $("#welcomeProject").hidden = !p;
  if (p) $("#welcomeProject").textContent = "📁 " + p.name;
}

export function renderMessages() {
  const box = $("#messages");
  box.innerHTML = "";
  els.clear();
  const conv = state.current;
  const path = pathOf(conv);
  if (!path.length) return welcome();
  $("#welcome").hidden = true;
  const renderedGroups = new Set();
  path.forEach((n, i) => {
    if (n.role === "assistant" && n.cmpGroup && n.cmpPending) {
      if (renderedGroups.has(n.cmpGroup)) return;
      renderedGroups.add(n.cmpGroup);
      box.append(compareEl(conv, n));
    } else box.append(messageEl(conv, n, i === path.length - 1));
  });
}

function compareEl(conv, node) {
  const group = siblingsOf(conv, node).filter((s) => s.cmpGroup === node.cmpGroup);
  const wrap = el("div", { class: "compare" });
  for (const n of group) {
    const m = el("div", { class: "msg assistant", "data-id": n.id },
      el("div", { class: "cmp-head", text: n.model }),
      el("div", { class: "content" }),
      el("button", { class: "btn small", text: "Chọn câu trả lời này", disabled: !!state.controller, onclick: () => {
        group.forEach((g) => delete g.cmpPending);
        select(conv, n);
        put("convs", conv);
        renderMessages();
      } }));
    els.set(n.id, m);
    fillAssistant(m, n, false);
    wrap.append(m);
  }
  return wrap;
}

function branchNav(conv, node) {
  const sibs = siblingsOf(conv, node);
  if (sibs.length < 2) return null;
  const i = sibs.findIndex((s) => s.id === node.id);
  const go = (d) => () => {
    if (state.controller) return;
    switchBranch(conv, node, d);
    put("convs", conv);
    renderMessages();
  };
  return el("span", { class: "branch" },
    el("button", { class: "icon-btn", text: "‹", disabled: i === 0, "aria-label": "Phiên bản trước", onclick: go(-1) }),
    el("span", { text: `${i + 1}/${sibs.length}` }),
    el("button", { class: "icon-btn", text: "›", disabled: i === sibs.length - 1, "aria-label": "Phiên bản sau", onclick: go(1) }));
}

const btn = (icon, title, onclick, cls = "") => el("button", { class: "icon-btn " + cls, html: icon, title, "aria-label": title, onclick });

function messageEl(conv, n, isLast) {
  const node = el("div", { class: "msg " + n.role, "data-id": n.id });
  els.set(n.id, node);
  if (n.role === "user") {
    if (n.images?.length) node.append(el("div", { class: "imgs" }, ...n.images.map((src) => el("img", { src, alt: "Ảnh đính kèm" }))));
    if (n.files?.length) node.append(el("div", { class: "chips end" }, ...n.files.map((f) => fileChip(f))));
    if (n.scheduled) node.append(el("div", { class: "muted small", html: ICON.clock + " Tác vụ đã lên lịch · " + fmtTime(n.created, true) }));
    node.append(el("div", { class: "bubble", text: n.content }));
    node.append(el("div", { class: "actions" },
      branchNav(conv, n),
      btn(ICON.copy, "Sao chép", (e) => copyText(n.content, e.currentTarget)),
      btn(ICON.edit, "Sửa", () => editInline(conv, n, node))));
    return node;
  }
  node.append(el("div", { class: "content" }));
  fillAssistant(node, n, false);
  const answer = () => splitThinking(n.content).answer;
  const acts = el("div", { class: "actions" },
    branchNav(conv, n),
    btn(ICON.copy, "Sao chép", (e) => copyText(answer(), e.currentTarget)),
    isLast && btn(ICON.retry, "Tạo lại", () => regenerate(conv, n)),
    btn(ICON.speaker, "Đọc to", (e) => speak(answer(), e.currentTarget)),
    btn(ICON.up, "Hữu ích", () => feedback(conv, n, "up"), n.feedback === "up" ? "on" : ""),
    btn(ICON.down, "Chưa tốt", () => feedback(conv, n, "down"), n.feedback === "down" ? "on" : ""),
    btn(ICON.more, "Thêm", () => moreMenu(conv, n)),
    el("span", { class: "meta", text: metaText(n) }));
  node.append(acts);
  return node;
}

function metaText(n) {
  const parts = [modelLabel(n.model)];
  const tokens = n.usage?.completion_tokens || (n.content ? estimateTokens(n.content + (n.reasoning || "")) : 0);
  if (tokens) parts.push(fmtNum(tokens) + " tokens");
  if (n.ms && tokens) {
    const gen = Math.max(1, n.ms - (n.firstTokenMs || 0)) / 1000;
    parts.push(Math.round(tokens / gen) + " tok/s");
  }
  return parts.filter(Boolean).join(" · ");
}

/** (Re)paint an assistant message body. */
export function fillAssistant(node, msg, streaming) {
  const content = node.querySelector(".content");
  const { think: inlineThink, answer, thinkingOpen } = splitThinking(msg.content);
  const think = [msg.reasoning, inlineThink].filter(Boolean).join("\n");
  let html = "";
  if (think) {
    const still = streaming && (thinkingOpen || !answer) && !msg.steps?.some((s) => s.status === "running");
    const open = content.querySelector(".thinking")?.open ?? still;
    html += `<details class="thinking"${open ? " open" : ""}><summary>${still ? "Đang suy nghĩ…" : "Đã suy nghĩ"}</summary><div class="think-body">${escapeHtml(think)}</div></details>`;
  }
  if (msg.steps?.length) {
    html += `<div class="steps">` + msg.steps.map((s) => (s.agents ? agentsStep(s) :
      `<details class="step ${s.status}"><summary>${ICON.tool}<span>${escapeHtml(s.label)}${s.status === "running" ? "…" : ""}</span><code>${escapeHtml(shortArgs(s.args))}</code></summary>${s.result ? `<pre>${escapeHtml(s.result)}</pre>` : ""}</details>`)).join("") + `</div>`;
  }
  html += renderMarkdown(answer);
  if (msg.images?.length) html += `<div class="gen-imgs">${msg.images.map((u) => (/^data:image\//.test(u) ? `<a href="${escapeHtml(u)}" target="_blank"><img src="${escapeHtml(u)}" alt="Ảnh được tạo"></a>` : `<a class="ext-img" href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">🖼 Mở ảnh được tạo</a>`)).join("")}</div>`;
  if (msg.outFiles?.length) html += `<div class="out-files">${msg.outFiles.map((f, i) => `<a class="out-file" href="${escapeHtml(f.dataUrl)}" download="${escapeHtml(f.name)}" data-i="${i}">${ICON.file}<span><b>${escapeHtml(f.name)}</b><small>${fmtNum(Math.ceil(f.size / 1024))} KB${f.savedTo ? " · đã lưu vào " + escapeHtml(f.savedTo) : ""}</small></span>${ICON.arrowDown}</a>`).join("")}</div>`;
  if (msg.sources?.length) html += `<div class="sources"><b>Nguồn</b>${msg.sources.map((s) => `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener"><span>${s.n}</span>${escapeHtml(s.title || s.url)}</a>`).join("")}</div>`;
  if (msg.commit && !streaming) {
    const c = msg.commit;
    html += `<div class="commit-line">📦 Đã commit ${c.files.length} file lên <code>${escapeHtml(c.branch)}</code> · <a href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.sha.slice(0, 7))}</a><small>${escapeHtml(c.files.slice(0, 6).join(", ") + (c.files.length > 6 ? "…" : ""))}</small></div>`;
  }
  if (msg.notice && !streaming && !msg.error) html += `<div class="notice" role="status">${escapeHtml(msg.notice)}</div>`;
  if (msg.error) html += `<div class="err">${escapeHtml(msg.error)}</div>`;
  if (msg.stopped && !streaming) html += `<div class="muted small">⏹ Đã dừng</div>`;
  content.innerHTML = html;
  content.classList.toggle("cursor", !!streaming);
  if (!streaming && ["length", "interrupted", "tool_limit"].includes(msg.finish) && !state.controller) {
    content.append(el("button", { class: "btn small continue", text: "Tiếp tục ▸", onclick: () => continueNode(state.current, msg) }));
  }
  const tb = content.querySelector(".think-body");
  if (tb && streaming) tb.scrollTop = tb.scrollHeight;
}

const AGENT_ICON = { queued: "⏳", running: "⟳", done: "✓", error: "⚠" };
/** A run_subagents step: one row per subagent, live while they work. */
function agentsStep(s) {
  const done = s.agents.filter((a) => a.status === "done" || a.status === "error").length;
  const rows = s.agents.map((a) =>
    `<li class="agent-row ${a.status}"><span class="agent-ic">${AGENT_ICON[a.status] || ""}</span><div><b>${escapeHtml(a.title)}</b>` +
    `${a.tools ? `<small> · ${a.tools} công cụ</small>` : ""}${a.preview ? `<p>${escapeHtml(a.preview)}</p>` : ""}</div></li>`).join("");
  return `<details class="step agents-step ${s.status}"${s.status === "running" ? " open" : ""}><summary>${ICON.tool}<span>${escapeHtml(s.label)} · ${done}/${s.agents.length} xong</span></summary><ul class="agents">${rows}</ul></details>`;
}

function shortArgs(a) {
  try {
    const o = JSON.parse(a || "{}");
    return Object.values(o).map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ").slice(0, 80);
  } catch {
    return (a || "").slice(0, 80);
  }
}

// ---------------- actions ----------------

function feedback(conv, n, v) {
  n.feedback = n.feedback === v ? undefined : v;
  put("convs", conv);
  renderMessages();
  if (n.feedback) toast(v === "up" ? "Cảm ơn phản hồi 👍" : "Đã ghi nhận 👎 — thử Tạo lại hoặc đổi model?");
}

function moreMenu(conv, n) {
  const answer = splitThinking(n.content).answer;
  actionMenu("Tin nhắn", [
    { label: "Tạo lại với model khác…", icon: ICON.retry, onClick: () => pickModel((m) => regenerate(conv, n, m)) },
    { label: "Ghi nhớ điều này…", icon: ICON.brain, onClick: async () => { const t = await promptText("Ghi nhớ", answer.slice(0, 200), { multiline: true }); if (t) addMemory(t); } },
    { label: "Sao chép dạng Markdown", icon: ICON.copy, onClick: () => copyText(answer) },
    { label: "Mở trong Canvas", icon: ICON.edit, onClick: async () => (await import("./features/canvas.js")).openCanvas(conv, answer) },
    { label: "Lên lịch chạy lại yêu cầu này…", icon: ICON.clock, onClick: () => {
      const user = conv.nodes[n.parentId];
      openTaskEditor(null);
      setTimeout(() => { const ta = document.querySelector("dialog textarea"); if (ta && user) ta.value = user.content; }, 30);
    } },
  ]);
}

function pickModel(cb) {
  const models = visibleModels();
  if (!models.length) return toast("Chưa có danh sách model");
  actionMenu("Chọn model", models.map((m) => ({ label: m, checked: m === settings.model, onClick: () => cb(m) })));
}

function editInline(conv, n, node) {
  if (state.controller) return;
  const bubble = node.querySelector(".bubble");
  const ta = el("textarea", { class: "field edit-box", rows: Math.min(10, n.content.split("\n").length + 1) });
  ta.value = n.content;
  const done = () => renderMessages();
  const save = async () => {
    const text = ta.value.trim();
    if (!text) return;
    const u = addNode(conv, n.parentId, { role: "user", content: text, images: n.images, files: n.files });
    put("convs", conv);
    renderMessages();
    await runAssistant(conv, u);
  };
  bubble.replaceWith(el("div", { class: "edit-wrap" }, ta, el("div", { class: "row end" },
    el("button", { class: "btn ghost", text: "Huỷ", onclick: done }),
    el("button", { class: "btn primary", text: "Gửi", onclick: save }))));
  node.querySelector(".actions").hidden = true;
  ta.focus();
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); if (e.key === "Escape") done(); });
}

function regenerate(conv, n, model) {
  if (state.controller) return;
  const user = conv.nodes[n.parentId];
  if (!user) return;
  runAssistant(conv, user, [model || settings.model]);
}

async function continueNode(conv, n) {
  if (state.controller) return;
  const controller = new AbortController();
  state.controller = controller;
  setBusy(true);
  const release = holdAwake();
  const messages = [...buildMessages(conv, n), { role: "user", content: "Tiếp tục chính xác từ chỗ bạn vừa dừng. Không lặp lại phần đã viết, không thêm lời dẫn." }];
  delete n.finish;
  delete n.error;
  delete n.notice;
  try {
    await generate({ messages, model: n.model || settings.model, node: n, signal: controller.signal, onUpdate: () => schedulePaint(n), useTools: false, joiner: "", conv });
  } catch (e) {
    if (e.name !== "AbortError") n.error = e.message;
  } finally {
    cancelPaint(n);
    state.controller = null;
    setBusy(false);
    release();
    put("convs", conv);
    if (conv === state.current) renderMessages();
    notifyIfHidden(conv, n);
  }
}

// ---------------- generation ----------------

/** After a turn in a GitHub workspace: commit what the AI changed to the conversation's branch. */
/** An answer iOS finished for us while Luna was suspended (features/background.js). */
export async function finishHandoff(conv, node) {
  const user = conv.nodes[node.parentId];
  if (user) await afterTurn(conv, user, [node]);
  if (conv !== state.current) conv.unread = true;
  else renderMessages();
}

async function afterTurn(conv, userNode, nodes) {
  if (!conv.ghPending || !Object.keys(conv.ghPending).length) return;
  const target = nodes.find((n) => !n.error) || nodes[0];
  try {
    const { commitConversation } = await import("./features/workspace.js");
    const text = typeof userNode.content === "string" ? userNode.content : "";
    const c = await commitConversation(conv, text, target.model);
    if (c) target.commit = c;
  } catch (e) {
    target.notice = `⚠️ Chưa commit được lên GitHub: ${e.message} Thay đổi vẫn được giữ — mở menu workspace (📁) → Commit thay đổi đang chờ.`;
  }
}

const pending = new Map();
function cancelPaint(n) {
  if (pending.has(n.id)) cancelAnimationFrame(pending.get(n.id));
  pending.delete(n.id);
}
function schedulePaint(n) {
  if (pending.has(n.id)) return;
  pending.set(n.id, requestAnimationFrame(() => {
    pending.delete(n.id);
    const node = els.get(n.id);
    if (node && node.isConnected) {
      fillAssistant(node, n, true);
      scrollToBottom();
    }
  }));
}

/** Generate one assistant reply per model under `userNode`. Returns the first reply node. */
export async function runAssistant(conv, userNode, models = [settings.model], { background = false, runner = generate } = {}) {
  const release = holdAwake(); // iPhone: keep running if the phone is locked meanwhile
  try {
    return await runAssistantInner(conv, userNode, models, { background, runner });
  } finally {
    release();
  }
}

async function runAssistantInner(conv, userNode, models, { background, runner }) {
  const gid = models.length > 1 ? uid() : undefined;
  const nodes = models.map((m) => addNode(conv, userNode.id, { role: "assistant", content: "", model: m, cmpGroup: gid, cmpPending: gid ? true : undefined }));
  select(conv, nodes[0]);
  conv.updated = Date.now();
  conv.model = models[0];
  put("convs", conv);
  const controller = new AbortController();
  const visible = conv === state.current;
  if (!background || visible) {
    state.controller = controller;
    setBusy(true);
  }
  if (visible) {
    renderMessages();
    for (const n of nodes) {
      const node = els.get(n.id);
      if (node) { fillAssistant(node, n, true); node.querySelector(".actions")?.setAttribute("hidden", ""); }
    }
    scrollToBottom(true);
    haptic("light");
  }
  const messages = buildMessages(conv, userNode);
  await Promise.all(nodes.map(async (n) => {
    try {
      await runner({ messages, model: n.model, node: n, signal: controller.signal, onUpdate: () => schedulePaint(n), conv });
    } catch (e) {
      if (e.name === "AbortError") n.stopped = true;
      else n.error = e.message;
    }
  }));
  nodes.forEach(cancelPaint);
  await afterTurn(conv, userNode, nodes);
  if (state.controller === controller) {
    state.controller = null;
    setBusy(false);
  }
  conv.updated = Date.now();
  await put("convs", conv);
  if (conv === state.current) {
    renderMessages();
    scrollToBottom();
    haptic(nodes[0].error || nodes[0].notice ? "error" : "success");
  }
  emit("convs-change");
  notifyIfHidden(conv, nodes[0]);
  if (conv.titleAuto && !nodes[0].error) autoTitle(conv, userNode, nodes[0]);
  return nodes[0];
}

/** Used by the scheduler: send `prompt` in `conv` with `model`. */
export async function runInConv(conv, prompt, model) {
  const parent = lastNode(conv);
  const u = addNode(conv, parent?.id, { role: "user", content: prompt, scheduled: true });
  if (conv !== state.current) conv.unread = true;
  return runAssistant(conv, u, [model], { background: true });
}

async function autoTitle(conv, userNode, asst) {
  if (!settings.autoTitle) return;
  conv.titleAuto = false;
  try {
    const r = await complete({
      model: settings.titleModel || asst.model || settings.model,
      stream: false,
      maxTokens: 200,
      temperature: 0.3,
      messages: [
        { role: "system", content: "Bạn đặt tiêu đề cho cuộc trò chuyện. Trả về DUY NHẤT một tiêu đề ngắn (tối đa 6 từ), cùng ngôn ngữ với người dùng, không dấu ngoặc kép, không dấu chấm cuối." },
        { role: "user", content: `Người dùng: ${userNode.content.slice(0, 600)}\n\nTrợ lý: ${splitThinking(asst.content).answer.slice(0, 600)}` },
      ],
    });
    const title = splitThinking(r.content).answer.split("\n").find((l) => l.trim())?.replace(/^["'“”#*\s]+|["'“”.*\s]+$/g, "").replace(/^(Tiêu đề|Title)\s*:\s*/i, "").slice(0, 70);
    if (title) {
      conv.title = title;
      await put("convs", conv);
      emit("convs-change");
    }
  } catch {
    /* keep the first-message title */
  }
}

// ---------------- composer ----------------

function setBusy(on) {
  const b = $("#sendBtn");
  b.classList.toggle("stop", on);
  b.setAttribute("aria-label", on ? "Dừng" : "Gửi");
  updateSendState();
}

function updateSendState() {
  $("#sendBtn").disabled = !state.controller && !$("#input").value.trim() && !state.pendingImages.length && !state.pendingFiles.length;
}

function autoGrow() {
  const t = $("#input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + "px";
  updateSendState();
}

export async function send(textArg, { research = state.researchOn } = {}) {
  const input = $("#input");
  let text = (textArg ?? input.value).trim();
  const rc = text.match(/^\/nghiencuu(?:\s+([\s\S]*))?$/);
  if (rc) { text = (rc[1] || "").trim(); research = true; if (!text) { toast("Gõ: /nghiencuu <câu hỏi cần nghiên cứu>"); return; } }
  if (!text && !state.pendingImages.length && !state.pendingFiles.length) return;
  if (state.controller) return;
  if (!REMOTE && !(await import("./models.js")).anySourceReady()) {
    toast("Hãy thêm nguồn AI và API key trước");
    (await import("./settings.js")).openSettings();
    return;
  }
  if (!settings.model) {
    toast("Hãy chọn model");
    openModelSheet();
    return;
  }
  // Built-in slash commands
  const cmd = text.match(/^\/(anh|nho|lich)(?:\s+([\s\S]*))?$/);
  if (cmd) {
    const arg = (cmd[2] || "").trim();
    if (cmd[1] === "nho") { if (arg && (await addMemory(arg))) clearComposer(); else if (!arg) toast("Gõ: /nho <điều cần ghi nhớ>"); return; }
    if (cmd[1] === "lich") { clearComposer(); openTaskEditor(null); setTimeout(() => { const ta = document.querySelector("dialog textarea"); if (ta) ta.value = arg; }, 30); return; }
    if (cmd[1] === "anh") return imageCommand(arg);
  }
  const conv = ensureConv(text || state.pendingFiles[0]?.name || "Ảnh");
  for (const n of pathOf(conv)) if (n.cmpPending) { siblingsOf(conv, n).forEach((s) => delete s.cmpPending); }
  const parent = lastNode(conv);
  const u = addNode(conv, parent?.id, {
    role: "user",
    content: text,
    images: state.pendingImages.length ? state.pendingImages : undefined,
    files: state.pendingFiles.length ? state.pendingFiles : undefined,
  });
  clearComposer();
  if (research) {
    u.research = true;
    const { research: runner } = await import("./features/research.js");
    return runAssistant(conv, u, [settings.model], { runner });
  }
  const models = settings.compareModel && settings.compareModel !== settings.model ? [settings.model, settings.compareModel] : [settings.model];
  return runAssistant(conv, u, models);
}

function clearComposer() {
  state.pendingImages = [];
  state.pendingFiles = [];
  renderAttachments();
  $("#input").value = "";
  autoGrow();
}

async function imageCommand(prompt) {
  if (!settings.imageModel) return toast("Chọn model tạo ảnh trong Cài đặt → Công cụ");
  if (!prompt) return toast("Gõ: /anh <mô tả ảnh>");
  const conv = ensureConv("🎨 " + prompt);
  const u = addNode(conv, lastNode(conv)?.id, { role: "user", content: "/anh " + prompt });
  const a = addNode(conv, u.id, { role: "assistant", content: "", model: settings.imageModel });
  clearComposer();
  state.controller = new AbortController();
  setBusy(true);
  renderMessages();
  fillAssistant(els.get(a.id), { ...a, content: "Đang tạo ảnh…" }, true);
  try {
    a.images = [await generateImage(prompt, state.controller.signal)];
  } catch (e) {
    a.error = e.name === "AbortError" ? undefined : e.message;
  }
  state.controller = null;
  setBusy(false);
  conv.updated = Date.now();
  await put("convs", conv);
  renderMessages();
  emit("convs-change");
}

export function exportConvMarkdown(conv) {
  const lines = [`# ${conv.title}`, ""];
  for (const n of pathOf(conv)) {
    lines.push(n.role === "user" ? "## 🧑 Bạn" : `## 🤖 ${n.model || "Trợ lý"}`, "");
    if (n.files?.length) lines.push(n.files.map((f) => `📎 ${f.name}`).join(", "), "");
    lines.push(n.role === "user" ? n.content : splitThinking(n.content).answer, "");
  }
  download(`${conv.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60)}.md`, lines.join("\n"), "text/markdown");
}

export function initChat() {
  // Files the AI created: the app shells save them through a native "Save as" dialog.
  $("#messages").addEventListener("click", (e) => {
    const a = e.target.closest("a.out-file");
    if (!a || !NATIVE) return;
    e.preventDefault();
    native("export", { filename: a.getAttribute("download"), base64: a.href.split(",")[1] }).catch((err) => toast(err.message));
  });
  const input = $("#input");
  input.addEventListener("input", autoGrow);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    if (settings.enterToSend || (!isMobile() && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      send();
    }
  });
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  document.addEventListener("composer-change", updateSendState);
  initSlashMenu(input, (kind, p) => kind === "hint" && toast(p.desc));

  $("#sendBtn").onclick = () => (state.controller ? state.controller.abort() : send());
  $("#fileInput").onchange = async (e) => { await addFiles([...e.target.files]); e.target.value = ""; };
  $("#styleBtn").onclick = openStyleMenu;
  updateStyleChip();

  const mic = $("#micBtn");
  mic.hidden = !dictationAvailable();
  mic.onclick = () => {
    const base = input.value ? input.value.replace(/\s*$/, " ") : "";
    toggleDictation((text) => { input.value = base + text; autoGrow(); }, (on) => mic.classList.toggle("on", on));
  };

  const rb = $("#researchBtn");
  const syncResearch = () => { rb.classList.toggle("active", state.researchOn); rb.setAttribute("aria-pressed", String(state.researchOn)); rb.querySelector("span").textContent = state.researchOn ? "Nghiên cứu" : ""; };
  rb.onclick = () => {
    state.researchOn = !state.researchOn;
    if (state.researchOn && !settings.tavilyKey && !REMOTE) toast("Nghiên cứu sâu cần Tavily API key (Cài đặt → Công cụ)", 4000);
    syncResearch();
  };
  document.addEventListener("research-change", syncResearch);
  const vc = $("#voiceChatBtn");
  vc.hidden = !dictationAvailable() || !window.speechSynthesis;
  vc.onclick = async () => (await import("./features/voicechat.js")).startVoiceChat();
  $("#findBtn").onclick = async () => (await import("./features/find.js")).openFind();
  document.addEventListener("keydown", async (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f" && $("#messages").children.length) {
      e.preventDefault();
      (await import("./features/find.js")).openFind();
    }
  });

  // drag & drop files anywhere on the chat
  const main = $("#main");
  main.addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); main.classList.add("dropping"); } });
  main.addEventListener("dragleave", (e) => { if (e.target === main || !main.contains(e.relatedTarget)) main.classList.remove("dropping"); });
  main.addEventListener("drop", (e) => { e.preventDefault(); main.classList.remove("dropping"); addFiles([...e.dataTransfer.files]); });

  // scroll-to-bottom button
  const chat = $("#chat");
  const sb = $("#scrollBtn");
  chat.addEventListener("scroll", () => { sb.hidden = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 300; }, { passive: true });
  sb.onclick = () => chat.scrollTo({ top: chat.scrollHeight, behavior: "smooth" });

  // code block buttons
  $("#messages").addEventListener("click", (e) => {
    const copy = e.target.closest(".cb-copy");
    const prev = e.target.closest(".cb-preview");
    const cite = e.target.closest(".cite");
    if (copy) {
      const code = copy.closest(".codeblock").querySelector("code").textContent;
      copyText(code).then(() => { copy.textContent = "Đã chép"; setTimeout(() => (copy.textContent = "Sao chép"), 1200); });
    } else if (prev) openArtifact(prev.closest(".codeblock").querySelector("code").textContent);
    else if (cite) {
      const a = cite.closest(".msg")?.querySelectorAll(".sources a")[+cite.dataset.n - 1];
      if (a) window.open(a.href, "_blank");
    }
  });
  document.querySelectorAll(".suggestions button").forEach((b) => (b.onclick = () => send(b.dataset.p)));
}

export { autoGrow, updateSendState, setBusy };
