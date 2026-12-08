// Workspace file operations for the page (and for remote clients): list / readBytes / write / search,
// confined to folders the user picked. Same contract as apple/Sources/Workspace.swift.
"use strict";
const path = require("node:path");
const fs = require("node:fs");

const IGNORE = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".idea", ".vscode", "DerivedData", "Pods", ".DS_Store", "target"]);
const MAX_BYTES = 25 * 1024 * 1024;

/** Absolute path of `rel` inside `root`; refuses anything that escapes it (.., absolute paths, symlinks). */
function resolveIn(root, rel = ".") {
  const parts = String(rel).replace(/\\/g, "/").split("/").filter((s) => s && s !== ".");
  if (parts.includes("..")) throw new Error("Không được dùng '..' — đường dẫn phải nằm trong workspace");
  const full = path.resolve(root, ...parts);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("Đường dẫn nằm ngoài workspace");
  // Follow symlinks for paths that exist and check again.
  let real = full;
  try { real = fs.realpathSync(full); } catch {}
  const realRoot = fs.realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error("Đường dẫn trỏ ra ngoài workspace");
  return full;
}

const rel = (root, full) => path.relative(root, full).split(path.sep).join("/");

async function list(root, { path: p, recursive }) {
  const entries = [];
  const walk = async (dir, depth) => {
    let items;
    try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of items) {
      if (entries.length >= 500) return;
      if (IGNORE.has(d.name)) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        entries.push({ path: rel(base, full), type: "dir" });
        if (recursive && depth < 4) await walk(full, depth + 1);
      } else if (d.isFile()) {
        const st = await fs.promises.stat(full).catch(() => null);
        entries.push({ path: rel(base, full), type: "file", size: st ? st.size : 0 });
      }
    }
  };
  const base = resolveIn(root, p);
  await walk(base, 0);
  return { entries, truncated: entries.length >= 500 };
}

async function readBytes(root, { path: p }) {
  const full = resolveIn(root, p);
  const st = await fs.promises.stat(full);
  if (!st.isFile()) throw new Error("Không phải file: " + p);
  if (st.size > MAX_BYTES) throw new Error("File quá lớn (" + Math.round(st.size / 1048576) + " MB)");
  return { base64: (await fs.promises.readFile(full)).toString("base64"), size: st.size };
}

async function write(root, { path: p, content, base64 }) {
  const full = resolveIn(root, p);
  await fs.promises.mkdir(path.dirname(full), { recursive: true });
  await fs.promises.writeFile(full, base64 ? Buffer.from(base64, "base64") : String(content ?? ""), base64 ? undefined : "utf8");
  return { ok: true };
}

async function search(root, { query, path: p }) {
  const q = String(query || "").toLowerCase();
  if (!q) throw new Error("Thiếu nội dung cần tìm");
  const base = resolveIn(root, p);
  const matches = [];
  let scanned = 0;
  const walk = async (dir) => {
    let items;
    try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const d of items) {
      if (matches.length >= 100 || scanned > 5000) return;
      if (IGNORE.has(d.name)) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) { await walk(full); continue; }
      if (!d.isFile()) continue;
      scanned++;
      const r = rel(base, full);
      if (d.name.toLowerCase().includes(q)) matches.push({ path: r, line: 0, text: "(tên file khớp)" });
      const st = await fs.promises.stat(full).catch(() => null);
      if (!st || st.size > 1_000_000) continue;
      const text = await fs.promises.readFile(full, "utf8").catch(() => "");
      if (text.slice(0, 1000).includes("\u0000")) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && matches.length < 100; i++) {
        if (lines[i].toLowerCase().includes(q)) matches.push({ path: r, line: i + 1, text: lines[i].trim().slice(0, 200) });
      }
    }
  };
  await walk(base);
  return { matches, truncated: matches.length >= 100 };
}

const OPS = { list, readBytes, write, search };

async function run(root, op, args) {
  if (!OPS[op]) throw new Error("Thao tác không hỗ trợ: " + op);
  if (!root || !fs.existsSync(root)) throw new Error("Không tìm thấy thư mục workspace (có thể đã bị đổi tên hoặc xoá)");
  return OPS[op](path.resolve(root), args || {});
}

module.exports = { run, resolveIn };
