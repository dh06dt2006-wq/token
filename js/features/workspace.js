// Workspaces: a local folder the AI may read (and, with your OK, write) for one conversation.
// Each conversation picks its own workspace, so work on different projects stays separate.
//
// Backends, same operations everywhere (list / read / readBytes / write / search):
//  • "native"  – the app shells: Windows (desktop/main.js, Node fs), iOS/macOS (Workspace.swift,
//                folders picked by the user, remembered with bookmarks)
//  • "handle"  – Chrome / Edge on a computer: File System Access API (showDirectoryPicker)
//  On a phone connected by Remote access, the computer's "native" folders are used through it (remote.js).
import { settings, saveSettings, state } from "../state.js";
import { getKV, setKV, put } from "../store.js";
import { NATIVE, native } from "../native.js";
import { REMOTE } from "../remote-env.js";
import { $, el, ICON, uid, toast, actionMenu, openSheet, promptText } from "../ui.js";

const IGNORE = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".idea", ".vscode", "DerivedData", "Pods", ".DS_Store", "target"]);
const MAX_READ = 120_000;

// ---------------- registry ----------------

export const allWorkspaces = () => getKV("workspaces", []);
const saveAll = (list) => setKV("workspaces", list);
export const findWorkspace = (id) => (id ? allWorkspaces().find((w) => w.id === id) : null);

/** Workspace of the open conversation, or the one chosen for the next new chat. */
export function activeWorkspace(conv = state.current) {
  return findWorkspace(conv ? conv.workspaceId : settings.workspaceId);
}

export const canPickFolder = () => !REMOTE && (NATIVE || "showDirectoryPicker" in window);

async function addWorkspace() {
  let ws;
  try {
    if (NATIVE) {
      const r = await native("fsPick");
      if (!r) return null;
      ws = { id: uid(), name: r.name, kind: "native", ref: r.ref, path: r.path || r.name };
    } else if ("showDirectoryPicker" in window) {
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      ws = { id: uid(), name: handle.name, kind: "handle", handle, path: handle.name };
    } else {
      toast("Trình duyệt này không mở được thư mục. Hãy dùng app Windows/macOS/iOS, Chrome/Edge trên máy tính, hoặc Truy cập từ xa tới máy tính.", 6000);
      return null;
    }
  } catch (e) {
    if (e.name !== "AbortError") toast("Không mở được thư mục: " + (e.message || e), 4000);
    return null;
  }
  ws.created = Date.now();
  ws.instructions = "";
  ws.autoWrite = false;
  await saveAll([...allWorkspaces(), ws]);
  return ws;
}

async function updateWorkspace(ws, patch) {
  await saveAll(allWorkspaces().map((w) => (w.id === ws.id ? Object.assign(w, patch) : w)));
}

async function removeWorkspace(ws) {
  await saveAll(allWorkspaces().filter((w) => w.id !== ws.id));
  if (ws.kind === "native") native("fsForget", { ref: ws.ref }).catch(() => {});
  if (settings.workspaceId === ws.id) { settings.workspaceId = ""; saveSettings(); }
}

export async function setConvWorkspace(id) {
  settings.workspaceId = id || "";
  saveSettings();
  if (state.current) {
    state.current.workspaceId = id || null;
    await put("convs", state.current);
  }
  updateWorkspaceChip();
  document.dispatchEvent(new Event("convs-change"));
}

// ---------------- paths ----------------

/** "a/b/../c" → error; "./src\\x.js" → ["src","x.js"]. Paths are always relative to the workspace root. */
export function splitPath(p) {
  const parts = String(p || "").replace(/\\/g, "/").split("/").filter((s) => s && s !== ".");
  if (parts.some((s) => s === "..")) throw new Error("Không được dùng '..' — đường dẫn phải nằm trong workspace");
  return parts;
}
const joinPath = (parts) => parts.join("/") || ".";

// ---------------- File System Access backend (Chrome / Edge) ----------------

async function ensurePermission(handle, write) {
  const mode = write ? "readwrite" : "read";
  if ((await handle.queryPermission?.({ mode })) === "granted") return;
  // Only works right after a click; the workspace chip offers a "grant access" action for that.
  if ((await handle.requestPermission?.({ mode }).catch(() => "denied")) === "granted") return;
  throw new Error("Trình duyệt chưa cho phép truy cập thư mục. Bấm nút workspace (📁) cạnh ô nhập → Cấp quyền truy cập, rồi thử lại.");
}

async function dirAt(root, parts, create = false) {
  let d = root;
  for (const p of parts) d = await d.getDirectoryHandle(p, { create });
  return d;
}

async function fileAt(root, parts, create = false) {
  if (!parts.length) throw new Error("Thiếu tên file");
  const dir = await dirAt(root, parts.slice(0, -1), create);
  return dir.getFileHandle(parts.at(-1), { create });
}

const handleOps = {
  async list(root, { path, recursive }) {
    const entries = [];
    const walk = async (dir, prefix, depth) => {
      for await (const [name, h] of dir.entries()) {
        if (entries.length >= 500) return;
        if (IGNORE.has(name)) continue;
        const rel = prefix ? prefix + "/" + name : name;
        if (h.kind === "directory") {
          entries.push({ path: rel, type: "dir" });
          if (recursive && depth < 4) await walk(h, rel, depth + 1);
        } else {
          const f = await h.getFile();
          entries.push({ path: rel, type: "file", size: f.size });
        }
      }
    };
    const parts = splitPath(path);
    await walk(await dirAt(root, parts), "", 0);
    return { entries, truncated: entries.length >= 500 };
  },
  async readBytes(root, { path }) {
    return (await fileAt(root, splitPath(path))).getFile();
  },
  async write(root, { path, content, base64 }) {
    const h = await fileAt(root, splitPath(path), true);
    const w = await h.createWritable();
    await w.write(base64 ? b64ToBlob(base64) : content);
    await w.close();
    return { ok: true };
  },
  async search(root, { query, path }) {
    const matches = [];
    const q = query.toLowerCase();
    let scanned = 0;
    const walk = async (dir, prefix) => {
      for await (const [name, h] of dir.entries()) {
        if (matches.length >= 100 || scanned > 3000) return;
        if (IGNORE.has(name)) continue;
        const rel = prefix ? prefix + "/" + name : name;
        if (h.kind === "directory") { await walk(h, rel); continue; }
        scanned++;
        if (name.toLowerCase().includes(q)) matches.push({ path: rel, line: 0, text: "(tên file khớp)" });
        const f = await h.getFile();
        if (f.size > 1_000_000) continue;
        const text = await f.text();
        if (text.slice(0, 1000).includes("\u0000")) continue;
        text.split("\n").forEach((line, i) => {
          if (matches.length < 100 && line.toLowerCase().includes(q)) matches.push({ path: rel, line: i + 1, text: line.trim().slice(0, 200) });
        });
      }
    };
    await walk(await dirAt(root, splitPath(path)), "");
    return { matches, truncated: matches.length >= 100 };
  },
};

// ---------------- one entry point for every backend ----------------

const b64ToBlob = (b64) => new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]);

async function op(ws, name, args) {
  if (ws.kind === "handle") {
    await ensurePermission(ws.handle, name === "write");
    return handleOps[name](ws.handle, args);
  }
  if (REMOTE) {
    // Folders of the computer this page is served from: the computer runs the operation.
    if (ws.kind !== "native") throw new Error("Workspace này không nằm trên máy tính đang kết nối");
    const { remoteFs } = await import("./remote.js");
    const r = await remoteFs(ws, name, args);
    return name === "readBytes" ? b64ToBlob(r.base64) : r;
  }
  const r = await native("fs", { ref: ws.ref, op: name, ...args, content: args.content });
  return name === "readBytes" ? b64ToBlob(r.base64) : r;
}

const isBinary = (text) => text.slice(0, 2000).includes("\u0000");

/** Text of a workspace file; PDFs, Word and Excel are converted to text. */
export async function readText(ws, path) {
  const blob = await op(ws, "readBytes", { path });
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) {
    const { pdfText } = await import("./files.js");
    return pdfText(blob);
  }
  if (/\.(xlsx|xlsm|xls|ods)$/.test(lower)) {
    const { spreadsheetText } = await import("./sheets.js");
    return spreadsheetText(blob);
  }
  if (lower.endsWith(".docx")) {
    const { docxText } = await import("./sheets.js");
    return docxText(blob);
  }
  const text = await blob.text();
  if (isBinary(text)) throw new Error("File nhị phân, không đọc được dạng văn bản");
  return text;
}

async function confirmWrite(ws, path, content, verb, from) {
  if (ws.autoWrite) return true;
  const preview = content.length > 600 ? content.slice(0, 600) + "\n…" : content;
  return confirm(`${from ? `Subagent “${from}”` : "AI"} muốn ${verb} file trong workspace “${ws.name}”:\n${path} (${content.length.toLocaleString("vi-VN")} ký tự)\n\n${preview}\n\nĐồng ý?`);
}

const blobToB64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Save a generated file (Blob) into the workspace, after asking. Returns true if written. */
export async function writeWorkspaceFile(ws, path, blob) {
  splitPath(path);
  if (!ws.autoWrite && !confirm(`Lưu file vào workspace “${ws.name}”:\n${path} (${blob.size.toLocaleString("vi-VN")} byte)?`)) return false;
  await op(ws, "write", { path, base64: await blobToB64(blob) });
  return true;
}

// ---------------- tools for the model ----------------

// Parallel subagents may edit the same file: each read-modify-write of a path waits for the previous one.
const fileLocks = new Map();
async function withFileLock(ws, path, fn) {
  const key = ws.id + "\u0000" + path;
  const prev = fileLocks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  fileLocks.set(key, tail);
  try { return await run; } finally { if (fileLocks.get(key) === tail) fileLocks.delete(key); }
}

function needWs(ctx) {
  if (!ctx.workspace) throw new Error("Cuộc trò chuyện này chưa gắn workspace");
  return ctx.workspace;
}

export const WORKSPACE_TOOLS = {
  ws_list_files: {
    label: "Xem thư mục",
    schema: {
      description: "Liệt kê file và thư mục trong workspace (thư mục cục bộ của người dùng). Bỏ qua .git, node_modules…",
      parameters: { type: "object", properties: {
        path: { type: "string", description: "Đường dẫn tương đối với gốc workspace, mặc định '.'" },
        recursive: { type: "boolean", description: "Liệt kê cả thư mục con (tối đa 4 cấp, 500 mục)" },
      } },
    },
    run: async ({ path = ".", recursive = false }, ctx) => op(needWs(ctx), "list", { path, recursive: !!recursive }),
  },
  ws_read_file: {
    label: "Đọc file",
    schema: {
      description: "Đọc nội dung một file trong workspace. Hỗ trợ file văn bản/code, PDF, Word (.docx), Excel (.xlsx). Với file dài, đọc theo dòng.",
      parameters: { type: "object", properties: {
        path: { type: "string" },
        start_line: { type: "integer", description: "Dòng bắt đầu (từ 1)" },
        end_line: { type: "integer", description: "Dòng kết thúc (bao gồm)" },
      }, required: ["path"] },
    },
    run: async ({ path, start_line, end_line }, ctx) => {
      const text = await readText(needWs(ctx), path);
      const lines = text.split("\n");
      const s = Math.max(1, start_line || 1);
      const e = Math.min(lines.length, end_line || lines.length);
      let content = lines.slice(s - 1, e).join("\n");
      const truncated = content.length > MAX_READ;
      if (truncated) content = content.slice(0, MAX_READ);
      return { path, total_lines: lines.length, start_line: s, end_line: e, content, truncated: truncated ? "Nội dung bị cắt, hãy đọc tiếp bằng start_line/end_line" : undefined };
    },
  },
  ws_search: {
    label: "Tìm trong workspace",
    schema: {
      description: "Tìm chuỗi văn bản (không phân biệt hoa thường) trong tên file và nội dung các file của workspace. Trả về đường dẫn, số dòng và dòng khớp.",
      parameters: { type: "object", properties: { query: { type: "string" }, path: { type: "string", description: "Thư mục con để tìm, mặc định cả workspace" } }, required: ["query"] },
    },
    run: async ({ query, path = "." }, ctx) => op(needWs(ctx), "search", { query: String(query), path }),
  },
  ws_write_file: {
    label: "Ghi file",
    schema: {
      description: "Tạo mới hoặc ghi đè toàn bộ một file văn bản trong workspace (tự tạo thư mục). Người dùng sẽ được hỏi xác nhận. Với file có sẵn, ưu tiên ws_edit_file để sửa một đoạn.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    },
    run: async ({ path, content }, ctx) => {
      const ws = needWs(ctx);
      splitPath(path);
      return withFileLock(ws, path, async () => {
        if (!(await confirmWrite(ws, path, String(content), "ghi", ctx.agentTitle))) return { written: false, reason: "Người dùng từ chối" };
        await op(ws, "write", { path, content: String(content) });
        return { written: true, path, chars: String(content).length };
      });
    },
  },
  ws_edit_file: {
    label: "Sửa file",
    schema: {
      description: "Sửa một file văn bản trong workspace bằng cách thay đoạn old_text (phải khớp chính xác và chỉ xuất hiện một lần, trừ khi replace_all) bằng new_text.",
      parameters: { type: "object", properties: {
        path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" },
        replace_all: { type: "boolean" },
      }, required: ["path", "old_text", "new_text"] },
    },
    run: async ({ path, old_text, new_text, replace_all }, ctx) => {
      const ws = needWs(ctx);
      return withFileLock(ws, path, async () => {
      const blob = await op(ws, "readBytes", { path });
      const text = await blob.text();
      const count = old_text ? text.split(old_text).length - 1 : 0;
      if (!count) return { error: "Không tìm thấy old_text trong file (phải khớp chính xác, kể cả khoảng trắng)" };
      if (count > 1 && !replace_all) return { error: `old_text xuất hiện ${count} lần; thêm ngữ cảnh để duy nhất hoặc đặt replace_all` };
      const next = replace_all ? text.split(old_text).join(new_text) : text.replace(old_text, () => new_text);
      if (!(await confirmWrite(ws, path, `- ${old_text}\n+ ${new_text}`, "sửa", ctx.agentTitle))) return { edited: false, reason: "Người dùng từ chối" };
      await op(ws, "write", { path, content: next });
      return { edited: true, path, replacements: replace_all ? count : 1 };
      });
    },
  },
};

export function workspacePrompt(ws) {
  if (!ws) return "";
  return [
    `Bạn đang làm việc trong workspace “${ws.name}” — thư mục cục bộ ${ws.path} của người dùng${REMOTE ? " (trên máy tính, người dùng đang truy cập từ xa)" : ""}.`,
    "Dùng các công cụ ws_list_files, ws_search, ws_read_file để tìm hiểu trước khi trả lời; ws_edit_file / ws_write_file để thay đổi file (người dùng sẽ xác nhận). Đường dẫn luôn tương đối với gốc workspace. Đừng đoán nội dung file khi có thể đọc.",
    ws.instructions?.trim() ? "Hướng dẫn riêng của workspace:\n" + ws.instructions.trim() : "",
  ].filter(Boolean).join("\n");
}

// ---------------- UI: composer chip + menus ----------------

export function updateWorkspaceChip() {
  const btn = $("#wsBtn");
  if (!btn) return;
  const ws = activeWorkspace();
  btn.classList.toggle("active", !!ws);
  btn.title = ws ? `Workspace: ${ws.name} (${ws.path})` : "Chọn workspace (thư mục làm việc)";
  btn.querySelector("span").textContent = ws ? ws.name : "";
}

export function openWorkspaceMenu() {
  const cur = activeWorkspace();
  const list = allWorkspaces();
  actionMenu(state.current ? "Workspace của cuộc trò chuyện này" : "Workspace cho cuộc trò chuyện mới", [
    { label: "Không dùng workspace", checked: !cur, onClick: () => setConvWorkspace(null) },
    ...list.map((w) => ({
      label: `${w.name}${REMOTE ? " · trên máy tính" : ""}`,
      icon: ICON.folder,
      checked: cur?.id === w.id,
      onClick: async () => {
        if (w.kind === "handle") await ensurePermission(w.handle, true).catch((e) => toast(e.message, 4000));
        setConvWorkspace(w.id);
      },
    })),
    cur?.kind === "handle" && { label: "Cấp quyền truy cập thư mục", icon: ICON.check || "", onClick: () => ensurePermission(cur.handle, true).then(() => toast("Đã cấp quyền"), (e) => toast(e.message, 4000)) },
    canPickFolder() && { label: "Thêm thư mục…", icon: ICON.plus, onClick: async () => { const ws = await addWorkspace(); if (ws) setConvWorkspace(ws.id); } },
    !canPickFolder() && !REMOTE && { label: "Dùng thư mục trên máy tính (Truy cập từ xa)…", icon: ICON.globe, onClick: async () => (await import("./remote.js")).openRemoteConnect() },
    REMOTE && !list.length && { label: "Thêm workspace trên máy tính (app Windows) rồi chọn ở đây", icon: ICON.folder, onClick: () => {} },
    list.length && { label: "Quản lý workspace…", icon: ICON.edit, onClick: manageWorkspaces },
  ]);
}

export function manageWorkspaces() {
  const box = el("div", { class: "stack" });
  const render = () => {
    box.innerHTML = "";
    const list = allWorkspaces();
    if (!list.length) box.append(el("p", { class: "muted", text: "Chưa có workspace." }));
    for (const w of list) {
      const instr = el("textarea", { class: "field", rows: 3, placeholder: "Hướng dẫn riêng cho AI khi làm việc ở thư mục này (ví dụ: dự án React + TypeScript, chạy test bằng npm test)…" });
      instr.value = w.instructions || "";
      instr.onchange = () => updateWorkspace(w, { instructions: instr.value });
      box.append(el("div", { class: "card stack" },
        el("div", { class: "row" },
          el("strong", { text: w.name }),
          el("small", { class: "muted grow", text: " " + w.path }),
          el("button", { class: "btn ghost", type: "button", text: "Đổi tên", onclick: async () => {
            const name = await promptText("Tên workspace", w.name);
            if (name) { await updateWorkspace(w, { name }); render(); updateWorkspaceChip(); }
          } }),
          el("button", { class: "btn danger", type: "button", text: "Xoá", onclick: async () => {
            if (!confirm(`Bỏ workspace “${w.name}”? (Không xoá file trên máy)`)) return;
            await removeWorkspace(w); render(); updateWorkspaceChip();
          } })),
        instr,
        el("label", { class: "check" },
          el("input", { type: "checkbox", checked: !!w.autoWrite, onchange: (e) => updateWorkspace(w, { autoWrite: e.target.checked }) }),
          " Cho AI ghi/sửa file mà không cần hỏi")));
    }
    if (canPickFolder()) box.append(el("button", { class: "btn ghost", type: "button", text: "+ Thêm thư mục…", onclick: async () => { if (await addWorkspace()) render(); } }));
  };
  render();
  openSheet("Workspace", box, { wide: true });
}

export function initWorkspace() {
  $("#wsBtn")?.addEventListener("click", openWorkspaceMenu);
  document.addEventListener("convs-change", updateWorkspaceChip);
  updateWorkspaceChip();
}

