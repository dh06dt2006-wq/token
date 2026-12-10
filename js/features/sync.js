// Sync between devices (iPhone ↔ Mac…) through a private GitHub repository the user owns.
//
// Everything is encrypted on the device before it leaves (AES-256-GCM, key from the sync password
// with PBKDF2-SHA256 600 000 rounds), so GitHub only ever stores ciphertext. Layout in the repo:
//   v1/meta.json   {v, salt, check}            plain: no data, only what is needed to derive the key
//   v1/index.bin   {entries: {key: {h, t, f, d?}}, devices}   encrypted
//   v1/d/<f>.bin   one encrypted record (a conversation, project, task, a kv list or the settings)
// A key is "convs/<id>", "projects/<id>", "tasks/<id>", "kv/<name>" or "settings/main"; h is a hash of
// the record, t when it last changed, d a deletion time (tombstone, kept 90 days).
//
// Each device remembers the hash of every record as of its last sync ("base") and which records it
// changed since ("touched"). A sync downloads what changed elsewhere, uploads what changed here
// and, when both changed, merges: conversations node by node (two answers become two branches),
// lists by id, anything else by the newer change. One commit per sync; a race with another device
// (GitHub refuses the non-fast-forward update) just runs the sync again.
import { settings, saveSettings, state } from "../state.js";
import { data, applyChange, watchStore, findConv } from "../store.js";
import { gh, GitHubError, parseRepo } from "./github.js";
import { REMOTE } from "../remote-env.js";
import { PLATFORM } from "../native.js";

const ST = "fptchat.sync.state";
const DEVICE = "fptchat.deviceId";
const PBKDF2_ROUNDS = 600_000;
const TOMBSTONE_MS = 90 * 86_400_000;
export const SYNC_KV = ["memory", "prompts", "styles", "skills", "mcpServers", "workspaces", "pricing"];
/** Settings that follow the user from device to device (never this device's lock, haptics, …). */
const SYNC_SETTINGS = ["providers", "system", "temperature", "maxTokens", "enterToSend", "model", "autoTitle", "titleModel", "styleId",
  "memoryOn", "toolsOn", "subagentsOn", "toolRounds", "subagentMax", "subagentModel", "fetchProxy", "imageModel", "sttModel",
  "voiceLang", "ttsRate", "ttsPitch", "workspaceId", "skills", "compareModel", "baseUrl"];
const SECRET_SETTINGS = ["apiKey", "tavilyKey", "providerKeys"];

// ---------------- this device ----------------

export function deviceId() {
  let id = localStorage.getItem(DEVICE);
  if (!id) { id = "d" + crypto.getRandomValues(new Uint32Array(2)).join("").slice(0, 12); localStorage.setItem(DEVICE, id); }
  return id;
}
export const deviceName = () => ({ ios: "iPhone/iPad", macos: "Mac", windows: "Windows", web: "Trình duyệt" })[PLATFORM] || PLATFORM;

let st = loadState();
function loadState() {
  try { return { base: {}, touched: {}, ref: null, last: 0, error: "", devices: {}, ...JSON.parse(localStorage.getItem(ST) || "{}") }; }
  catch { return { base: {}, touched: {}, ref: null, last: 0, error: "", devices: {} }; }
}
let saveTimer;
function saveState(now = false) {
  clearTimeout(saveTimer);
  const go = () => localStorage.setItem(ST, JSON.stringify(st));
  if (now) go(); else saveTimer = setTimeout(go, 300);
}

export const syncEnabled = () => !REMOTE && !!settings.syncOn && !!parseRepo(settings.syncRepo) && !!settings.syncPass && !!settings.githubToken;
export const syncStatus = () => ({ last: st.last, error: st.error, running: !!running, devices: st.devices || {} });

// ---------------- crypto ----------------

const te = new TextEncoder(), td = new TextDecoder();
function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s) => Uint8Array.from(atob(s.replace(/\s+/g, "")), (c) => c.charCodeAt(0));

async function sha(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(text)));
  return [...d.slice(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
/** JSON with sorted keys, so the same record hashes the same on every device. */
const canon = (v) => JSON.stringify(v ?? null, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
export const hashOf = (value) => sha(canon(value));

let keyCache = null; // {pass, salt, key}
async function keyFor(salt) {
  if (keyCache?.pass === settings.syncPass && keyCache.salt === salt) return keyCache.key;
  const base = await crypto.subtle.importKey("raw", te.encode(settings.syncPass), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: unb64(salt), iterations: PBKDF2_ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  keyCache = { pass: settings.syncPass, salt, key };
  return key;
}

const canZip = typeof CompressionStream === "function";
async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
/** value → bytes: [version 1 = json | 2 = gzip json][12-byte iv][AES-GCM ciphertext] */
export async function encrypt(key, value) {
  let plain = te.encode(JSON.stringify(value));
  const ver = canZip ? 2 : 1;
  if (ver === 2) plain = await pipe(plain, new CompressionStream("gzip"));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const out = new Uint8Array(13 + ct.length);
  out[0] = ver; out.set(iv, 1); out.set(ct, 13);
  return out;
}
export async function decrypt(key, bytes) {
  const plainZ = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(1, 13) }, key, bytes.subarray(13)));
  const plain = bytes[0] === 2 ? await pipe(plainZ, new DecompressionStream("gzip")) : plainZ;
  return JSON.parse(td.decode(plain));
}

// ---------------- GitHub ----------------

function repo() {
  const r = parseRepo(settings.syncRepo);
  if (!r) throw new Error("Chưa đặt repo đồng bộ (dạng owner/tên-repo).");
  return { ...r, path: `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}` };
}

async function branchOf(r) {
  if (r.branch) return r.branch;
  const info = await gh(r.path);
  if (!info.private) throw new Error(`Repo ${r.owner}/${r.repo} đang để công khai. Chỉ dùng repo riêng tư (Private) cho đồng bộ.`);
  return info.default_branch || "main";
}

async function headOf(r, branch) {
  try { return (await gh(`${r.path}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`)).object.sha; }
  catch (e) { if (e instanceof GitHubError && (e.status === 409 || e.status === 404)) return null; throw e; }
}

async function filesAt(r, commit) {
  const c = await gh(`${r.path}/git/commits/${commit}`);
  const t = await gh(`${r.path}/git/trees/${c.tree.sha}?recursive=1`);
  return { tree: c.tree.sha, files: Object.fromEntries((t.tree || []).filter((e) => e.type === "blob").map((e) => [e.path, e.sha])) };
}

const readBlob = async (r, blobSha) => unb64((await gh(`${r.path}/git/blobs/${blobSha}`)).content);

/** First device: an empty repo gets v1/meta.json (the contents API can make the first commit). */
async function createMeta(r, branch) {
  const meta = { v: 1, salt: b64(crypto.getRandomValues(new Uint8Array(16))), kdf: `PBKDF2-SHA256/${PBKDF2_ROUNDS}` };
  meta.check = b64(await encrypt(await keyFor(meta.salt), "luna-sync"));
  const res = await gh(`${r.path}/contents/v1/meta.json`, { method: "PUT", body: { message: "Luna: bắt đầu đồng bộ", content: b64(te.encode(JSON.stringify(meta, null, 2))), branch } });
  return { meta, head: res.commit.sha };
}

// ---------------- local records ----------------

function localValue(k) {
  const [store, ...rest] = k.split("/");
  const id = rest.join("/");
  if (store === "settings") {
    const out = {};
    for (const s of id === "keys" ? SECRET_SETTINGS : SYNC_SETTINGS) out[s] = settings[s];
    return out;
  }
  if (store === "kv") {
    const v = data.kv[id];
    if (v === undefined) return undefined;
    return id === "workspaces" ? (v || []).filter((w) => w.kind === "github") : v;
  }
  const rec = data[store]?.find((x) => x.id === id);
  return rec ? JSON.parse(JSON.stringify(rec)) : undefined;
}

function localKeys() {
  const out = ["settings/main"];
  if (settings.syncKeys) out.push("settings/keys");
  for (const s of ["convs", "projects", "tasks"]) for (const r of data[s]) out.push(`${s}/${r.id}`);
  for (const k of SYNC_KV) if (data.kv[k] !== undefined) out.push("kv/" + k);
  return out;
}

let applyingSettings = false;
async function applyLocal(k, value) {
  const [store, ...rest] = k.split("/");
  const id = rest.join("/");
  if (store === "settings") {
    applyingSettings = true;
    try {
      const allowed = id === "keys" ? SECRET_SETTINGS : SYNC_SETTINGS;
      for (const [s, v] of Object.entries(value || {})) if (allowed.includes(s)) settings[s] = v;
      saveSettings();
    } finally { applyingSettings = false; }
    return;
  }
  if (store === "kv") {
    let v = value;
    if (id === "workspaces") v = [...(data.kv.workspaces || []).filter((w) => w.kind !== "github"), ...(value || [])];
    return applyChange({ op: "kv", key: id, val: v });
  }
  if (value === undefined) return applyChange({ op: "remove", store, id });
  // Keep the object the UI holds (state.current): update it in place.
  const cur = data[store].find((x) => x.id === id);
  if (cur) {
    for (const key of Object.keys(cur)) if (!(key in value)) delete cur[key];
    Object.assign(cur, value);
    return applyChange({ op: "put", store, obj: cur });
  }
  return applyChange({ op: "put", store, obj: value });
}

// ---------------- merging ----------------

/** Both devices changed `k`: combine. `lt` / `rt` = when each side changed it. */
export function merge(k, local, remote, lt, rt) {
  const store = k.split("/")[0];
  const [older, newer] = rt > lt ? [local, remote] : [remote, local];
  if (store === "convs") return mergeConv(older, newer);
  if (store === "kv") return mergeValue(older, newer);
  if (store === "settings") return Object.fromEntries([...new Set([...Object.keys(older || {}), ...Object.keys(newer || {})])].map((s) => [s, s in (newer || {}) ? mergeValue(older?.[s], newer[s]) : older[s]]));
  return newer;
}

/** Union of the two message trees; where both have a message, the newer copy of the conversation wins. */
export function mergeConv(older, newer) {
  const nodes = { ...older.nodes };
  for (const [id, n] of Object.entries(newer.nodes || {})) {
    const o = nodes[id];
    // Keep the longer text when the newer copy has the same message cut shorter (an answer still streaming there).
    nodes[id] = o && (o.content || "").length > (n.content || "").length && (o.content || "").startsWith(n.content || "") ? { ...n, content: o.content, finish: o.finish } : n;
  }
  return { ...older, ...newer, nodes, updated: Math.max(older.updated || 0, newer.updated || 0) };
}

function mergeValue(older, newer) {
  if (Array.isArray(older) && Array.isArray(newer) && [...older, ...newer].every((x) => x && typeof x === "object" && "id" in x)) {
    const byId = new Map(older.map((x) => [x.id, x]));
    for (const x of newer) byId.set(x.id, x);
    return [...byId.values()];
  }
  if (older && newer && typeof older === "object" && typeof newer === "object" && !Array.isArray(older) && !Array.isArray(newer)) return { ...older, ...newer };
  return newer;
}

// ---------------- the sync ----------------

let running = null;
let again = false;

/** Run a sync now (or join the one already running). Resolves to a short summary. */
export function syncNow({ quiet = true } = {}) {
  if (!syncEnabled()) return Promise.resolve(null);
  if (running) { again = true; return running; }
  running = (async () => {
    emitStatus();
    try {
      let out;
      for (let attempt = 0; ; attempt++) {
        try { out = await syncOnce(); break; }
        catch (e) {
          // Another device pushed in between: start over from its commit.
          if (e instanceof GitHubError && e.status === 422 && attempt < 3) continue;
          throw e;
        }
      }
      st.error = "";
      st.last = Date.now();
      return out;
    } catch (e) {
      st.error = e.message || String(e);
      if (!quiet) throw e;
      return null;
    } finally {
      saveState(true);
      running = null;
      emitStatus();
      if (again) { again = false; setTimeout(() => syncNow(), 50); }
    }
  })();
  return running;
}

async function syncOnce() {
  const r = repo();
  const branch = await branchOf(r);
  let head = await headOf(r, branch);
  let meta;
  if (!head) ({ meta, head } = await createMeta(r, branch));
  const { tree, files } = await filesAt(r, head);
  if (!meta) {
    if (!files["v1/meta.json"]) throw new Error(`Repo ${r.owner}/${r.repo} đã có nội dung khác. Hãy dùng một repo trống, chỉ dành cho Luna.`);
    meta = JSON.parse(td.decode(await readBlob(r, files["v1/meta.json"])));
  }
  const key = await keyFor(meta.salt);
  try { if ((await decrypt(key, unb64(meta.check))) !== "luna-sync") throw 0; }
  catch { throw new Error("Sai mật khẩu đồng bộ: dữ liệu trong repo được mã hoá bằng mật khẩu khác. Nhập đúng mật khẩu đã dùng trên máy kia."); }

  const index = files["v1/index.bin"] ? await decrypt(key, await readBlob(r, files["v1/index.bin"])) : { v: 1, entries: {}, devices: {} };
  index.entries ||= {};
  index.devices ||= {};
  const startedAt = Date.now();
  const touched = { ...st.touched };
  const keys = new Set([...Object.keys(index.entries), ...Object.keys(st.base), ...Object.keys(touched), ...localKeys()]);
  const uploads = []; // {k, value, h}
  const tombstones = []; // k
  let appliedHere = 0;
  const busyConv = state.controller ? state.current?.id : null; // an answer is being written there

  for (const k of keys) {
    if (k.startsWith("kv/") && !SYNC_KV.includes(k.slice(3))) continue;
    if (k === "settings/keys" && !settings.syncKeys) continue; // API keys only where the user asked for it
    if (busyConv && k === "convs/" + busyConv) continue; // next time, once the answer is done
    const R = index.entries[k];
    const B = st.base[k];
    const local = localValue(k);
    const lh = local === undefined ? undefined : await hashOf(local);
    // Gone here but synced before (and not as a deletion): deleted on this device.
    const localChanged = local === undefined ? !!B && !B.startsWith("x") : lh !== B;
    const remoteChanged = (R?.h ?? undefined) !== B;
    if (!localChanged && !remoteChanged) continue;
    const remoteValue = async () => (R && !R.d ? decrypt(key, await readBlob(r, files[`v1/d/${R.f}.bin`])) : undefined);

    if (remoteChanged && !localChanged) {
      if (R?.d) { if (local !== undefined) { await applyLocal(k, undefined); appliedHere++; } }
      else if (R) { await applyLocal(k, await remoteValue()); appliedHere++; }
      st.base[k] = R?.h;
      if (!R) delete st.base[k];
      continue;
    }
    const lt = touched[k] || 0;
    if (localChanged && !remoteChanged) {
      if (local === undefined) tombstones.push(k);
      else uploads.push({ k, value: local, h: lh, t: lt || startedAt });
      continue;
    }
    // Both changed.
    const rt = R?.d || R?.t || 0;
    if (local === undefined && (!R || R.d)) { st.base[k] = R?.h; continue; }
    if (local === undefined) {
      if (rt > lt) { await applyLocal(k, await remoteValue()); appliedHere++; st.base[k] = R.h; }
      else tombstones.push(k);
      continue;
    }
    if (!R || R.d) {
      if (R?.d && R.d > lt) { await applyLocal(k, undefined); appliedHere++; st.base[k] = R.h; }
      else uploads.push({ k, value: local, h: lh, t: lt || startedAt });
      continue;
    }
    const rv = await remoteValue();
    const merged = merge(k, local, rv, lt, rt);
    const mh = await hashOf(merged);
    if (mh !== lh) { await applyLocal(k, merged); appliedHere++; }
    if (mh !== R.h) uploads.push({ k, value: merged, h: mh, t: Math.max(lt, rt, startedAt) });
    else st.base[k] = R.h;
  }

  // Forget old tombstones; note this device.
  for (const [k, e] of Object.entries(index.entries)) if (e.d && startedAt - e.d > TOMBSTONE_MS) delete index.entries[k];
  const me = deviceId();
  const seenStale = !index.devices[me] || startedAt - (index.devices[me].seen || 0) > 86_400_000 || index.devices[me].name !== deviceName();

  let commitSha = head;
  if (uploads.length || tombstones.length || seenStale) {
    const entries = [];
    for (const u of uploads) {
      const f = (await sha("f:" + u.k)).slice(0, 24);
      const blob = await gh(`${r.path}/git/blobs`, { method: "POST", body: { content: b64(await encrypt(key, u.value)), encoding: "base64" } });
      entries.push({ path: `v1/d/${f}.bin`, mode: "100644", type: "blob", sha: blob.sha });
      index.entries[u.k] = { h: u.h, t: u.t, f };
    }
    for (const k of tombstones) {
      const e = index.entries[k];
      if (e?.f && files[`v1/d/${e.f}.bin`]) entries.push({ path: `v1/d/${e.f}.bin`, mode: "100644", type: "blob", sha: null });
      index.entries[k] = { h: "x" + startedAt, t: startedAt, d: startedAt };
    }
    index.devices[me] = { name: deviceName(), seen: startedAt };
    const ib = await gh(`${r.path}/git/blobs`, { method: "POST", body: { content: b64(await encrypt(key, index)), encoding: "base64" } });
    entries.push({ path: "v1/index.bin", mode: "100644", type: "blob", sha: ib.sha });
    const t = await gh(`${r.path}/git/trees`, { method: "POST", body: { base_tree: tree, tree: entries } });
    const what = uploads.length + tombstones.length;
    const c = await gh(`${r.path}/git/commits`, { method: "POST", body: { message: `Luna (${deviceName()}): ${what ? `đồng bộ ${what} mục` : "cập nhật thiết bị"}`, tree: t.sha, parents: [head] } });
    await gh(`${r.path}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`, { method: "PATCH", body: { sha: c.sha, force: false } });
    commitSha = c.sha;
    for (const u of uploads) st.base[u.k] = u.h;
    for (const k of tombstones) st.base[k] = index.entries[k].h;
  }
  // Changes made while this sync ran stay marked for the next one.
  for (const [k, t] of Object.entries(touched)) if (st.touched[k] === t) delete st.touched[k];
  st.ref = commitSha;
  st.devices = index.devices;
  if (appliedHere) afterRemoteChanges();
  return { applied: appliedHere, uploaded: uploads.length + tombstones.length };
}

async function afterRemoteChanges() {
  document.dispatchEvent(new Event("convs-change"));
  document.dispatchEvent(new Event("tasks-change"));
  document.dispatchEvent(new Event("settings-change"));
  const chat = await import("../chat.js");
  if (state.current && !findConv(state.current.id)) chat.newChat();
  else if (state.current && !state.controller) chat.renderMessages();
  (await import("../models.js")).updateModelLabels?.();
}

function emitStatus() {
  document.dispatchEvent(new CustomEvent("sync-status", { detail: syncStatus() }));
}

// ---------------- when to sync ----------------

let debounce;
const soon = (ms = 4000) => { clearTimeout(debounce); debounce = setTimeout(() => syncNow(), ms); };

/** Mark everything on this device as new, e.g. when sync is turned on. Older records lose conflicts. */
export function markAllLocal() {
  for (const k of localKeys()) {
    const [s, ...rest] = k.split("/");
    const rec = data[s]?.find?.((x) => x.id === rest.join("/"));
    st.touched[k] ||= rec?.updated || rec?.created || 1;
  }
  st.base = {};
  st.ref = null;
  saveState(true);
}

export function resetSyncState() {
  st = { base: {}, touched: {}, ref: null, last: 0, error: "", devices: {} };
  keyCache = null;
  saveState(true);
}

export function initSync() {
  if (REMOTE) return;
  watchStore((c) => {
    const k = c.op === "kv" ? "kv/" + c.key : `${c.store}/${c.op === "put" ? c.obj.id : c.id}`;
    if (c.op === "kv" && !SYNC_KV.includes(c.key)) return;
    st.touched[k] = Date.now();
    saveState();
    if (syncEnabled()) soon();
  });
  document.addEventListener("settings-saved", () => {
    if (applyingSettings) return;
    st.touched["settings/main"] = st.touched["settings/keys"] = Date.now();
    saveState();
    if (syncEnabled()) soon(8000);
  });
  // syncNow() does nothing while sync is off, so these can always be in place.
  setTimeout(() => syncNow(), 1500);
  setInterval(() => document.visibilityState === "visible" && syncNow(), 120_000);
  document.addEventListener("visibilitychange", () => syncNow());
  document.addEventListener("sync-status", paintBadge);
  paintBadge();
}

/** Small mark on the Settings button: syncing / last sync failed. */
function paintBadge() {
  const btn = document.getElementById("openSettings");
  if (!btn) return;
  let b = btn.querySelector(".sync-badge");
  if (!b) { b = document.createElement("span"); b.className = "sync-badge"; btn.append(b); }
  const s = syncStatus();
  b.hidden = !syncEnabled() || (!s.running && !s.error);
  b.textContent = s.error ? "⚠️" : "🔄";
  b.classList.toggle("spin", s.running);
  b.title = s.error ? "Đồng bộ lỗi: " + s.error : "Đang đồng bộ…";
}

// ---------------- settings sheet ----------------

const fmtAgo = (t) => (t ? new Date(t).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "chưa");

export async function openSyncSettings() {
  const { el, openSheet, toast } = await import("../ui.js");
  const repoIn = el("input", { class: "field mono", placeholder: "ten-ban/luna-sync", value: settings.syncRepo || "", spellcheck: false, autocomplete: "off" });
  const passIn = el("input", { class: "field", type: "password", autocomplete: "new-password", placeholder: "Mật khẩu đồng bộ (giống nhau trên mọi máy)", value: settings.syncPass || "" });
  const keysIn = el("input", { type: "checkbox", checked: !!settings.syncKeys });
  const out = el("p", { class: "small", role: "status" });
  const status = el("div", { class: "muted small" });
  const paint = () => {
    const s = syncStatus();
    const devs = Object.entries(s.devices || {}).map(([id, d]) => d.name + (id === deviceId() ? " (máy này)" : "") + ` · ${fmtAgo(d.seen)}`);
    status.textContent = !settings.syncOn ? "Đồng bộ đang tắt." :
      (s.running ? "Đang đồng bộ… " : "") + `Lần đồng bộ gần nhất: ${fmtAgo(s.last)}.` + (devs.length ? " Thiết bị: " + devs.join("; ") + "." : "") + (s.error ? " ⚠️ " + s.error : "");
  };
  paint();
  const onStatus = () => paint();
  document.addEventListener("sync-status", onStatus);

  const run = async (label, fn) => {
    out.textContent = label;
    try { out.textContent = (await fn()) || ""; } catch (e) { out.textContent = "⚠️ " + (e.message || e); }
    paint();
  };
  const createRepo = () => run("Đang tạo repo…", async () => {
    const name = parseRepo(repoIn.value)?.repo || repoIn.value.trim() || "luna-sync";
    if (!settings.githubToken) throw new Error("Chưa có GitHub token (Cài đặt → Công cụ → GitHub token).");
    try {
      const r = await gh("/user/repos", { method: "POST", body: { name, private: true, description: "Dữ liệu đồng bộ của Luna (đã mã hoá)", auto_init: false } });
      repoIn.value = r.full_name;
      return `Đã tạo repo riêng tư ${r.full_name}. Nhớ cấp quyền Contents: Read and write cho repo này trong token (nếu token chỉ áp dụng cho một số repo).`;
    } catch (e) {
      if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) throw new Error("Token không được phép tạo repo. Tạo tay tại github.com/new (chọn Private, không thêm README), rồi nhập tên repo vào đây.");
      if (e instanceof GitHubError && e.status === 422) throw new Error(`Đã có repo tên “${name}”. Nhập owner/${name} để dùng nó (nên là repo trống, chỉ dành cho Luna).`);
      throw e;
    }
  });
  const save = () => run("Đang đồng bộ lần đầu…", async () => {
    const r = parseRepo(repoIn.value);
    if (!r) throw new Error("Nhập repo dạng owner/tên-repo.");
    if (!settings.githubToken) throw new Error("Chưa có GitHub token (Cài đặt → Công cụ → GitHub token, quyền Contents: Read and write).");
    if (passIn.value.length < 8) throw new Error("Mật khẩu đồng bộ cần ít nhất 8 ký tự.");
    const changedTarget = !settings.syncOn || `${r.owner}/${r.repo}` !== settings.syncRepo || passIn.value !== settings.syncPass;
    settings.syncRepo = `${r.owner}/${r.repo}`;
    settings.syncPass = passIn.value;
    settings.syncKeys = keysIn.checked;
    settings.syncOn = true;
    if (changedTarget) {
      resetSyncState();
      markAllLocal();
      // Tasks made before sync ran wherever the app was open: from now on they run on this device only.
      const { put } = await import("../store.js");
      for (const t of data.tasks) if (!t.device) { t.device = deviceId(); put("tasks", t); }
    }
    saveSettings();
    // Joining: the settings already in the repo (from the first device) win over this device's.
    if (changedTarget) { st.touched["settings/main"] = st.touched["settings/keys"] = 0; saveState(true); }
    const res = await syncNow({ quiet: false });
    return `✅ Đã đồng bộ: nhận ${res?.applied || 0}, gửi ${res?.uploaded || 0} mục.`;
  });

  const box = el("div", { class: "stack" },
    el("p", { class: "muted small", text: "Dùng chung lịch sử trò chuyện, dự án, tác vụ, bộ nhớ, prompt, phong cách, kỹ năng, máy chủ MCP, workspace GitHub và cài đặt chung giữa iPhone, Mac… qua một repo GitHub riêng tư của bạn. Dữ liệu được mã hoá trên máy bằng mật khẩu đồng bộ trước khi đẩy lên — GitHub không đọc được. Thư mục workspace trên máy không được đồng bộ." }),
    el("label", {}, "Repo riêng tư", repoIn,
      el("small", { class: "muted", text: "Một repo trống chỉ dành cho Luna. Token GitHub (Cài đặt → Công cụ) cần quyền Contents: Read and write cho repo này." })),
    el("div", { class: "row wrap" }, el("button", { type: "button", class: "btn ghost", text: "+ Tạo repo riêng tư mới", onclick: createRepo })),
    el("label", {}, "Mật khẩu đồng bộ", passIn,
      el("small", { class: "muted", text: "Nhập cùng một mật khẩu trên mọi máy. Quên mật khẩu thì không đọc được dữ liệu trong repo (dữ liệu trên từng máy vẫn còn)." })),
    el("label", { class: "check" }, keysIn, " Đồng bộ cả API key (đã mã hoá). Token GitHub và mật khẩu đồng bộ không bao giờ được đồng bộ."),
    el("div", { class: "row wrap" },
      el("button", { type: "button", class: "btn primary", text: settings.syncOn ? "Lưu & đồng bộ" : "Bật đồng bộ", onclick: save }),
      settings.syncOn && el("button", { type: "button", class: "btn ghost", text: "Đồng bộ ngay", onclick: () => run("Đang đồng bộ…", async () => { const r = await syncNow({ quiet: false }); return `✅ Nhận ${r?.applied || 0}, gửi ${r?.uploaded || 0} mục.`; }) }),
      settings.syncOn && el("button", { type: "button", class: "btn ghost", text: "Tắt đồng bộ", onclick: () => { settings.syncOn = false; saveSettings(); paint(); paintBadge(); toast("Đã tắt đồng bộ trên máy này"); } })),
    out, status);
  openSheet("🔄 Đồng bộ thiết bị", box, { onClose: () => document.removeEventListener("sync-status", onStatus) });
}

/** The scheduler runs a task only on the device it was assigned to (no double runs once synced). */
export const runsHere = (task) => !task.device || task.device === deviceId();
