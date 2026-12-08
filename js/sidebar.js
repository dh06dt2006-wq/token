// Sidebar: projects, scheduled tasks and conversations (pinned + grouped by date).
import { state } from "./state.js";
import { data, put, remove, findProject } from "./store.js";
import { $, el, ICON, isMobile, actionMenu, promptText, fmtTime } from "./ui.js";
import { openConv, newChat, exportConvMarkdown } from "./chat.js";
import { openProjectEditor } from "./features/projects.js";
import { openTaskEditor, openTaskHistory, runTask, setEnabled, describe } from "./features/scheduler.js";
import { NATIVE, native } from "./native.js";

export function openSidebar(open) {
  $("#app").classList.toggle("sb-open", open);
  $("#scrim").hidden = !open;
}
const closeOnMobile = () => isMobile() && openSidebar(false);

function groupOf(ts) {
  const d0 = new Date();
  d0.setHours(0, 0, 0, 0);
  const t = d0.getTime();
  if (ts >= t) return "Hôm nay";
  if (ts >= t - 86400e3) return "Hôm qua";
  if (ts >= t - 7 * 86400e3) return "7 ngày qua";
  if (ts >= t - 30 * 86400e3) return "30 ngày qua";
  return "Cũ hơn";
}

function convMenu(c) {
  actionMenu(c.title, [
    { label: "Đổi tên", icon: ICON.edit, onClick: async () => { const t = await promptText("Đổi tên", c.title); if (t) { c.title = t; c.titleAuto = false; await put("convs", c); renderSidebar(); } } },
    { label: c.pinned ? "Bỏ ghim" : "Ghim", icon: ICON.pin, onClick: () => { c.pinned = !c.pinned; put("convs", c); renderSidebar(); } },
    { label: "Chuyển vào dự án…", icon: ICON.folder, onClick: () => actionMenu("Chuyển vào dự án", [
      { label: "(Không thuộc dự án nào)", checked: !c.projectId, onClick: () => { c.projectId = null; put("convs", c); renderSidebar(); } },
      ...data.projects.map((p) => ({ label: p.name, checked: c.projectId === p.id, onClick: () => { c.projectId = p.id; put("convs", c); renderSidebar(); } })),
    ]) },
    { label: "Xuất Markdown", icon: ICON.file, onClick: () => exportConvMarkdown(c) },
    { label: "In / Lưu PDF", icon: ICON.file, onClick: () => { openConv(c.id); closeOnMobile(); setTimeout(() => (NATIVE ? native("print") : window.print()), 300); } },
    { label: "Xoá", icon: ICON.trash, danger: true, onClick: async () => {
      if (!confirm(`Xoá “${c.title}”?`)) return;
      await remove("convs", c.id);
      if (state.current?.id === c.id) newChat();
      renderSidebar();
    } },
  ]);
}

function convRow(c) {
  return el("div", { class: "conv" + (state.current?.id === c.id ? " active" : "") },
    el("a", { href: "#" + c.id, onclick: (e) => { e.preventDefault(); openConv(c.id); closeOnMobile(); } },
      c.unread && el("span", { class: "dot" }), c.pinned && el("span", { class: "pin", html: ICON.pin }), c.title || "Cuộc trò chuyện mới"),
    el("button", { class: "icon-btn", html: ICON.more, "aria-label": "Tuỳ chọn", onclick: () => convMenu(c) }));
}

function section(title, open, ...children) {
  const key = "fptchat.sb." + title;
  const d = el("details", { class: "sb-sec", open: localStorage.getItem(key) ? localStorage.getItem(key) === "1" : open },
    el("summary", { class: "sb-label" }, title), ...children);
  d.addEventListener("toggle", () => localStorage.setItem(key, d.open ? "1" : "0"));
  return d;
}

function taskRow(t) {
  return el("div", { class: "conv task" + (t.enabled ? "" : " paused") },
    el("a", { href: "#", onclick: (e) => { e.preventDefault(); if (t.convId && data.convs.some((c) => c.id === t.convId)) { openConv(t.convId); closeOnMobile(); } else openTaskEditor(t, renderSidebar); } },
      el("span", { class: "t-name", text: t.name }),
      el("span", { class: "t-meta", text: t.enabled ? (t.nextRunAt ? "⏰ " + fmtTime(t.nextRunAt, true) : "Đã xong") : "⏸ Tạm dừng" })),
    el("button", { class: "icon-btn", html: ICON.more, "aria-label": "Tuỳ chọn", onclick: () => actionMenu(t.name, [
      { label: "Chạy ngay", icon: ICON.play, onClick: () => runTask(t) },
      { label: "Sửa", icon: ICON.edit, onClick: () => openTaskEditor(t, renderSidebar) },
      { label: t.enabled ? "Tạm dừng" : "Tiếp tục", icon: ICON.clock, onClick: () => setEnabled(t, !t.enabled) },
      { label: "Lịch sử chạy", icon: ICON.file, onClick: () => openTaskHistory(t) },
    ]) }));
}

export function renderSidebar() {
  const body = $("#sbBody");
  const q = $("#search").value.toLowerCase().trim();
  body.innerHTML = "";
  const project = findProject(state.projectId);

  if (project) {
    body.append(el("div", { class: "proj-head" },
      el("button", { class: "link", text: "← Tất cả", onclick: () => { state.projectId = null; newChat(); } }),
      el("div", { class: "proj-title" }, el("span", { html: ICON.folder }), el("b", { text: project.name }),
        el("button", { class: "icon-btn", html: ICON.edit, title: "Sửa dự án", onclick: () => openProjectEditor(project, renderSidebar) })),
      project.instructions && el("p", { class: "muted small clamp", text: project.instructions }),
      project.files?.length ? el("p", { class: "muted small", text: `📎 ${project.files.length} tệp kiến thức` }) : null));
  } else if (!q) {
    body.append(section("Dự án", true,
      ...data.projects.slice().sort((a, b) => a.name.localeCompare(b.name)).map((p) =>
        el("div", { class: "conv" }, el("a", { href: "#", onclick: (e) => { e.preventDefault(); state.projectId = p.id; newChat(); closeOnMobile(); } }, el("span", { class: "pin", html: ICON.folder }), p.name),
          el("span", { class: "count", text: String(data.convs.filter((c) => c.projectId === p.id).length) }))),
      el("button", { class: "sb-add", html: ICON.plus + " Dự án mới", onclick: () => openProjectEditor(null, (p) => { if (p) { state.projectId = p.id; newChat(); closeOnMobile(); } }) })));
    body.append(section("Tác vụ đã lên lịch", data.tasks.length > 0,
      ...data.tasks.slice().sort((a, b) => (a.nextRunAt || Infinity) - (b.nextRunAt || Infinity)).map(taskRow),
      el("button", { class: "sb-add", html: ICON.plus + " Tác vụ mới", onclick: () => openTaskEditor(null, renderSidebar) })));
  }

  let convs = data.convs.filter((c) => (project ? c.projectId === project.id : true));
  if (q) convs = convs.filter((c) => c.title.toLowerCase().includes(q) || Object.values(c.nodes).some((n) => (n.content || "").toLowerCase().includes(q)));
  convs.sort((a, b) => b.updated - a.updated);
  const groups = new Map();
  for (const c of convs) {
    const g = c.pinned ? "Đã ghim" : groupOf(c.updated);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  const order = ["Đã ghim", "Hôm nay", "Hôm qua", "7 ngày qua", "30 ngày qua", "Cũ hơn"];
  for (const g of order) {
    if (!groups.has(g)) continue;
    body.append(el("div", { class: "sb-label" }, g), ...groups.get(g).map(convRow));
  }
  if (!convs.length) body.append(el("p", { class: "muted small pad", text: q ? "Không tìm thấy." : "Chưa có cuộc trò chuyện." }));
  void describe;
}

export function initSidebar() {
  $("#openSidebar").onclick = () => openSidebar(true);
  $("#closeSidebar").onclick = () => openSidebar(false);
  $("#scrim").onclick = () => openSidebar(false);
  $("#newChatSb").onclick = () => { newChat(); closeOnMobile(); };
  $("#search").oninput = renderSidebar;
  document.addEventListener("convs-change", renderSidebar);
  document.addEventListener("tasks-change", renderSidebar);
}
