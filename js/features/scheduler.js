// Scheduled tasks (like ChatGPT Tasks): run a prompt on a schedule, post the answer to the task's own
// conversation and notify.
//  • Browser/PWA: runs while the app is open (checks every 30 s) + catches up missed runs on open.
//  • iOS/macOS app: tasks are synced to Swift, which runs them in the background / menu bar and
//    hands the results back here (native "takeResults").
import { settings, saveSettings } from "../state.js";
import { data, put, remove, findConv } from "../store.js";
import { NATIVE, PLATFORM, native, onNative } from "../native.js";
import { REMOTE } from "../remote-env.js";
import { el, uid, openSheet, toast, fmtTime, ICON } from "../ui.js";
import { newConv, addNode } from "../tree.js";
import { composeSystem } from "../agent.js";
import { isAllowed } from "./policy.js";
import { deviceId, deviceName, runsHere, syncEnabled, syncStatus } from "./sync.js";

const WEEKDAYS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const HOUR = 3600_000;

function atTime(base, hhmm) {
  const [h, m] = (hhmm || "08:00").split(":").map(Number);
  const d = new Date(base);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}

/** Next run strictly after `from` (ms), or null if the task will not run again. */
export function computeNext(task, from = Date.now()) {
  const s = task.schedule;
  switch (s.type) {
    case "once": {
      // A one-off runs once; if its time already passed without running, it is due immediately.
      const t = new Date(`${s.date}T${s.time || "08:00"}`).getTime();
      return task.lastRunAt || Number.isNaN(t) ? null : t;
    }
    case "daily": {
      let d = atTime(from, s.time);
      if (d.getTime() <= from) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    case "weekly": {
      const days = s.days?.length ? s.days : [1];
      for (let i = 0; i < 8; i++) {
        const d = atTime(from, s.time);
        d.setDate(d.getDate() + i);
        if (days.includes(d.getDay()) && d.getTime() > from) return d.getTime();
      }
      return null;
    }
    case "interval": {
      const step = Math.max(0.25, Number(s.hours) || 1) * HOUR;
      const anchor = task.lastRunAt || task.created;
      let t = anchor + step;
      if (t <= from) t = from + step - ((from - anchor) % step);
      return t;
    }
  }
  return null;
}

/** The next `n` run times (for the native background runner). */
export function upcoming(task, n = 60) {
  const out = [];
  let t = task.nextRunAt;
  const tmp = { ...task };
  while (t && out.length < n) {
    out.push(t);
    tmp.lastRunAt = t;
    t = computeNext(tmp, t);
  }
  return out;
}

export function describe(task) {
  const s = task.schedule;
  if (s.type === "once") return `Một lần, ${s.time} ${new Date(s.date).toLocaleDateString("vi-VN")}`;
  if (s.type === "daily") return `Hằng ngày lúc ${s.time}`;
  if (s.type === "weekly") return `${(s.days || []).map((d) => WEEKDAYS[d]).join(", ")} lúc ${s.time}`;
  return `Mỗi ${s.hours} giờ`;
}

function ensureConv(task) {
  let conv = findConv(task.convId);
  if (!conv) {
    conv = newConv({ title: "⏰ " + task.name, titleAuto: false, taskId: task.id, projectId: task.projectId || null, model: task.model });
    task.convId = conv.id;
    put("convs", conv);
  }
  return conv;
}

function finishRun(task, at, ok, error) {
  task.lastRunAt = at;
  task.runs = [{ at, ok, error }, ...(task.runs || [])].slice(0, 20);
  task.nextRunAt = computeNext(task, Math.max(Date.now(), at));
  if (task.schedule.type === "once") task.enabled = false;
  put("tasks", task);
  document.dispatchEvent(new Event("tasks-change"));
}

async function notify(title, body) {
  if (NATIVE) return native("notify", { title, body: body.slice(0, 180) }).catch(() => {});
  if (settings.notifyOn && "Notification" in window && Notification.permission === "granted") {
    try { new Notification(title, { body: body.slice(0, 180), icon: "icons/icon-192.png" }); } catch {}
  }
}

const running = new Set();

/** Run a task now in the browser (same machinery as a normal chat turn). */
export async function runTask(task) {
  if (running.has(task.id)) return;
  running.add(task.id);
  const at = Date.now();
  const conv = ensureConv(task);
  const { runInConv } = await import("../chat.js");
  try {
    const node = await runInConv(conv, task.prompt, task.model || settings.model);
    const ok = !node.error;
    finishRun(task, at, ok, node.error);
    notify("⏰ " + task.name, ok ? node.content.replace(/<think>[\s\S]*?<\/think>/, "").trim() : "Lỗi: " + node.error);
  } catch (e) {
    finishRun(task, at, false, e.message);
  } finally {
    running.delete(task.id);
  }
}

export async function runDue() {
  if (!settings.apiKey) return;
  const now = Date.now();
  for (const t of data.tasks) if (t.enabled && runsHere(t) && t.nextRunAt && t.nextRunAt <= now) await runTask(t);
}

// ---------- native background runner ----------

export function syncNative() {
  if (!NATIVE) return;
  const tasks = data.tasks.filter((t) => t.enabled && runsHere(t)).map((t) => {
    const conv = findConv(t.convId) || { projectId: t.projectId };
    return {
      id: t.id,
      name: t.name,
      model: t.model || settings.model,
      times: upcoming(t),
      messages: [{ role: "system", content: composeSystem(conv) }, { role: "user", content: t.prompt }],
    };
  });
  native("syncTasks", { tasks }).catch(() => {});
}

/** Results of runs the native side did while the page wasn't running. */
async function takeNativeResults() {
  const results = (await native("takeResults").catch(() => null)) || [];
  for (const r of results) {
    const task = data.tasks.find((t) => t.id === r.taskId);
    if (!task) continue;
    const conv = ensureConv(task);
    const parent = Object.values(conv.nodes).length ? (await import("../tree.js")).lastNode(conv) : null;
    const u = addNode(conv, parent?.id, { role: "user", content: task.prompt, scheduled: true });
    addNode(conv, u.id, { role: "assistant", content: r.content || "", error: r.error || undefined, model: task.model, created: r.at });
    conv.updated = Date.now();
    conv.unread = true;
    await put("convs", conv);
    finishRun(task, r.at, !r.error, r.error);
  }
  if (results.length) {
    document.dispatchEvent(new Event("convs-change"));
    syncNative();
  }
}

export function initScheduler() {
  // Remote access: the computer runs the tasks; edits made here are synced to it.
  if (REMOTE) return;
  // Make sure every enabled task has a next run.
  for (const t of data.tasks) if (t.enabled && !t.nextRunAt) { t.nextRunAt = computeNext(t); put("tasks", t); }
  if (NATIVE) {
    takeNativeResults().then(syncNative);
    setInterval(takeNativeResults, 20_000);
    onNative("taskResults", takeNativeResults);
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && takeNativeResults());
    // Tasks that arrived from another device (sync): hand the native runner the new list.
    document.addEventListener("tasks-change", syncNative);
  } else {
    setTimeout(runDue, 3000);
    setInterval(runDue, 30_000);
  }
}

// ---------- create / edit ----------

export async function saveTask(task) {
  task.nextRunAt = task.enabled ? computeNext(task) : null;
  await put("tasks", task);
  syncNative();
  document.dispatchEvent(new Event("tasks-change"));
}

export async function deleteTask(task) {
  await remove("tasks", task.id);
  syncNative();
  document.dispatchEvent(new Event("tasks-change"));
}

export function setEnabled(task, on) {
  task.enabled = on;
  saveTask(task);
}

function blankTask() {
  const d = new Date(Date.now() + HOUR);
  return {
    id: uid(), name: "", prompt: "", model: "", projectId: null, enabled: true, created: Date.now(), runs: [], device: deviceId(),
    schedule: { type: "daily", time: "08:00", date: d.toISOString().slice(0, 10), days: [1, 2, 3, 4, 5], hours: 6 },
  };
}

export async function createTaskFromTool(a) {
  const t = blankTask();
  t.name = a.name || "Tác vụ";
  t.prompt = a.prompt || "";
  t.schedule = { ...t.schedule, type: a.type || "daily", time: a.time || t.schedule.time, date: a.date || t.schedule.date, days: a.days?.length ? a.days : t.schedule.days, hours: a.hours || t.schedule.hours };
  const next = computeNext(t);
  if (!confirm(`Tạo tác vụ “${t.name}”?\n${describe(t)}\nLần chạy đầu: ${next ? fmtTime(next, true) : "—"}`)) return { created: false, reason: "Người dùng từ chối" };
  await saveTask(t);
  return { created: true, schedule: describe(t), next_run: next ? new Date(next).toString() : null };
}

export function platformNote() {
  if (PLATFORM === "macos") return "Trên Mac: tác vụ chạy đúng giờ khi app đang mở (kể cả ẩn trên thanh menu).";
  if (REMOTE) return "Đang dùng từ xa: tác vụ chạy trên máy tính (app Windows) theo lịch, kết quả đồng bộ về đây.";
  if (PLATFORM === "windows") return "Trên Windows: tác vụ chạy đúng giờ khi app đang mở, kể cả khi đóng cửa sổ (app vẫn chạy ở khay hệ thống). Bật \"Mở cùng máy\" trong Cài đặt để không bị lỡ.";
  if (PLATFORM === "ios") return "Trên iPhone: iOS không cho chạy đúng giờ trong nền. App sẽ thông báo khi đến giờ, và chạy nền khi iOS cho phép. Mở app để chạy ngay.";
  return "Trên trình duyệt: tác vụ chỉ chạy khi app đang mở; lần bị lỡ sẽ được chạy bù khi mở lại.";
}

export function openTaskEditor(task, onDone) {
  const t = task ? structuredClone(task) : blankTask();
  const s = t.schedule;
  const name = el("input", { class: "field", value: t.name, placeholder: "Ví dụ: Tin công nghệ buổi sáng" });
  const prompt = el("textarea", { class: "field", rows: 4, placeholder: "Ví dụ: Tóm tắt 5 tin công nghệ/AI đáng chú ý nhất hôm nay." });
  prompt.value = t.prompt;
  const type = el("select", { class: "field" },
    ...[["once", "Một lần"], ["daily", "Hằng ngày"], ["weekly", "Các ngày trong tuần"], ["interval", "Mỗi N giờ"]]
      .map(([v, l]) => el("option", { value: v, text: l, selected: s.type === v })));
  const time = el("input", { class: "field", type: "time", value: s.time });
  const date = el("input", { class: "field", type: "date", value: s.date });
  const hours = el("input", { class: "field", type: "number", min: "0.25", step: "0.25", value: s.hours });
  const days = el("div", { class: "weekdays" }, ...WEEKDAYS.map((w, i) => el("label", {}, el("input", { type: "checkbox", value: i, checked: (s.days || []).includes(i) }), w)));
  const model = el("input", { class: "field", list: "modelDatalist", value: t.model, placeholder: `(mặc định: ${settings.model || "model đang chọn"})` });
  const project = el("select", { class: "field" }, el("option", { value: "", text: "(không)" }),
    ...data.projects.map((p) => el("option", { value: p.id, text: p.name, selected: p.id === t.projectId })));
  // Synced devices: only one of them runs the task, so it is not run twice.
  const devices = { ...syncStatus().devices, [deviceId()]: { name: deviceName() + " (máy này)" } };
  const runOn = (syncEnabled() || (t.device && t.device !== deviceId())) && el("select", { class: "field" },
    ...Object.entries(devices).map(([id, d]) => el("option", { value: id, text: d.name + (id !== deviceId() && d.name === deviceName() ? ` (${id.slice(-4)})` : ""), selected: (t.device || deviceId()) === id })));
  const rowTime = el("label", {}, "Giờ chạy", time);
  const rowDate = el("label", {}, "Ngày", date);
  const rowHours = el("label", {}, "Chu kỳ (giờ)", hours);
  const rowDays = el("div", {}, el("b", { text: "Các ngày" }), days);
  const sync = () => {
    rowTime.hidden = type.value === "interval";
    rowDate.hidden = type.value !== "once";
    rowHours.hidden = type.value !== "interval";
    rowDays.hidden = type.value !== "weekly";
  };
  type.onchange = sync;
  sync();
  const notifyRow = !NATIVE && el("label", { class: "check" },
    el("input", { type: "checkbox", checked: settings.notifyOn, onchange: async (e) => {
      if (e.target.checked && "Notification" in window) e.target.checked = (await Notification.requestPermission()) === "granted";
      settings.notifyOn = e.target.checked;
      saveSettings();
    } }), " Hiện thông báo khi có kết quả");

  const form = el("form", { class: "stack", method: "dialog" },
    el("label", {}, "Tên", name),
    el("label", {}, "Yêu cầu gửi cho AI", prompt),
    el("label", {}, "Lặp lại", type), rowTime, rowDate, rowHours, rowDays,
    el("div", { class: "grid2" }, el("label", {}, "Model", model), el("label", {}, "Dự án", project)),
    runOn && el("label", {}, "Chạy trên", runOn, el("small", { class: "muted", text: "Các máy đồng bộ với nhau đều thấy tác vụ, nhưng chỉ máy này chạy nó." })),
    notifyRow,
    el("p", { class: "muted small", text: platformNote() }),
    el("div", { class: "row" },
      task && el("button", { class: "btn danger", type: "button", text: "Xoá", onclick: async () => { if (confirm("Xoá tác vụ này?")) { await deleteTask(task); d.close(); onDone?.(); } } }),
      el("button", { class: "btn primary", type: "submit", text: task ? "Lưu" : "Tạo tác vụ" })));
  form.addEventListener("submit", async (e) => {
    if (!name.value.trim() || !prompt.value.trim()) { e.preventDefault(); toast("Cần nhập tên và yêu cầu"); return; }
    if (model.value.trim() && !isAllowed(model.value.trim())) { e.preventDefault(); toast("Model này không nằm trong danh sách được phép"); return; }
    Object.assign(t, { name: name.value.trim(), prompt: prompt.value.trim(), model: model.value.trim(), projectId: project.value || null, device: runOn ? runOn.value : t.device || deviceId() });
    t.schedule = { type: type.value, time: time.value || "08:00", date: date.value, hours: Number(hours.value) || 1, days: [...days.querySelectorAll("input:checked")].map((i) => +i.value) };
    if (!task) t.enabled = true;
    if (t.schedule.type === "once" && new Date(`${t.schedule.date}T${t.schedule.time}`).getTime() < Date.now() - 60_000) {
      e.preventDefault();
      toast("Thời điểm chạy đã qua, hãy chọn thời điểm trong tương lai");
      return;
    }
    if (task && task.lastRunAt && t.schedule.type === "once" && JSON.stringify(task.schedule) !== JSON.stringify(t.schedule)) t.lastRunAt = null;
    const target = task ? Object.assign(task, t) : t;
    await saveTask(target);
    if (target.enabled && !target.nextRunAt) toast("Lịch đã qua — tác vụ sẽ không chạy nữa.");
    else toast("Lần chạy tới: " + fmtTime(target.nextRunAt, true));
    onDone?.();
  });
  const d = openSheet(task ? "Sửa tác vụ" : "Tác vụ mới", form);
}

export function openTaskHistory(task) {
  const box = el("div", { class: "stack" },
    el("p", { class: "muted", text: describe(task) + (task.nextRunAt ? " · Lần tới: " + fmtTime(task.nextRunAt, true) : "") }),
    ...(task.runs?.length ? task.runs.map((r) => el("div", { class: "list-row" }, el("span", { html: r.ok ? "✅" : "❌" }), el("div", { class: "grow" }, fmtTime(r.at, true), r.error ? el("div", { class: "muted small", text: r.error }) : null)))
      : [el("p", { class: "muted", text: "Chưa chạy lần nào." })]));
  openSheet("Lịch sử: " + task.name, box);
}

export const taskIcon = ICON.clock;
