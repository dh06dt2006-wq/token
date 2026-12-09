// Runs scheduled tasks in the background while the app is open (also when it is hidden in
// the tray), like TaskRunner.swift. The page computes the run times and the messages
// (syncTasks); results wait here until the page collects them (takeResults).
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { app, net } = require("electron");

let state = { tasks: [], lastRun: {}, results: [] };
let running = false;
let hooks = null;
const file = () => path.join(app.getPath("userData"), "tasks.json");

function load() {
  try { state = { tasks: [], lastRun: {}, results: [], ...JSON.parse(fs.readFileSync(file(), "utf8")) }; } catch {}
}

function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + ".tmp", JSON.stringify(state));
  fs.renameSync(file() + ".tmp", file());
}

function sync(tasks) {
  state.tasks = tasks
    .filter((t) => t && t.id)
    .map((t) => ({ id: String(t.id), name: String(t.name || "Tác vụ"), model: String(t.model || ""), times: (t.times || []).map(Number), messages: t.messages || [] }));
  const ids = new Set(state.tasks.map((t) => t.id));
  for (const id of Object.keys(state.lastRun)) if (!ids.has(id)) delete state.lastRun[id];
  save();
}

function takeResults() {
  const out = state.results;
  state.results = [];
  if (out.length) save();
  return out;
}

const stripThinking = (s) => {
  const i = s.indexOf("</think>");
  return i < 0 ? s : s.slice(i + 8).trim();
};

async function complete(task) {
  const allowed = hooks.allowedModels ? hooks.allowedModels() : [];
  if (allowed.length && !allowed.includes(task.model)) return { content: "", error: `Model “${task.model}” không nằm trong danh sách được phép` };
  const { source, model } = hooks.resolve(task.model);
  const local = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(source.baseUrl + "/");
  if (!source.key && !local) return { content: "", error: "Chưa có API key" };
  const anthropic = source.kind === "anthropic";
  const headers = { "Content-Type": "application/json" };
  let body;
  if (anthropic) {
    headers["x-api-key"] = source.key;
    headers["anthropic-version"] = "2023-06-01";
    const system = task.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    body = { model, max_tokens: 16000, messages: task.messages.filter((m) => m.role !== "system") };
    if (system) body.system = system;
  } else {
    if (source.key) headers.Authorization = "Bearer " + source.key;
    body = { model, messages: task.messages, stream: false };
  }
  try {
    const res = await net.fetch(source.baseUrl + (anthropic ? "/messages" : "/chat/completions"), {
      method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000),
    });
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch {}
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || raw;
      return { content: "", error: `HTTP ${res.status}: ${String(msg).slice(0, 300)}` };
    }
    const content = anthropic
      ? (json?.content || []).filter((b) => b.type === "text").map((b) => b.text).join("")
      : json?.choices?.[0]?.message?.content || "";
    return { content: stripThinking(content), error: null };
  } catch (e) {
    return { content: "", error: String(e && e.message ? e.message : e) };
  }
}

async function runDue() {
  if (running || !hooks) return;
  running = true;
  try {
    const now = Date.now();
    let ran = false;
    for (const task of state.tasks) {
      const last = state.lastRun[task.id] || 0;
      const due = task.times.filter((t) => t <= now && t > last);
      if (!due.length) continue;
      const at = Math.max(...due);
      state.lastRun[task.id] = at;
      save();
      const { content, error } = await complete(task);
      const r = { taskId: task.id, at, content };
      if (error) r.error = error;
      state.results.push(r);
      save();
      hooks.notify("⏰ " + task.name, error ? "Lỗi: " + error : content);
      ran = true;
    }
    if (ran) hooks.onResults();
  } finally {
    running = false;
  }
}

function start(h) {
  hooks = h;
  load();
  runDue();
  setInterval(runDue, 60_000);
}

module.exports = { start, sync, takeResults, runDue, stripThinking };
