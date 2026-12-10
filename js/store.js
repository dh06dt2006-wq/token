// Persistent storage in IndexedDB (localStorage tops out at ~5 MB, too small once images are attached).
// Everything is loaded into memory at start-up; writes go straight through.
import { fromLinear } from "./tree.js";
import { REMOTE, rjson, remoteInfo } from "./remote-env.js";
import { vaultOn, unlockScreen, seal, unseal } from "./features/vault.js";

/** kv entries kept unencrypted: folder handles can't be serialized (they hold no file contents). */
const PLAIN_KV = new Set(["workspaces"]);

const DB_NAME = "fptchat";
const STORES = ["convs", "projects", "tasks"];
let db;

export const data = { convs: [], projects: [], tasks: [], kv: {} };

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// Change feed: the Windows app mirrors every change to phones connected by Remote access.
let listener = null;
let applying = false;
export const onStoreChange = (fn) => { listener = fn; };
// Other watchers (device sync): told about changes made on this device only.
const watchers = new Set();
export const watchStore = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
const changed = (c) => {
  if (applying) return;
  listener?.(c);
  for (const w of watchers) try { w(c); } catch (e) { console.error(e); }
};

/** A change made on another device: apply it here without echoing it back. */
export async function applyChange(c) {
  applying = true;
  try {
    if (c.op === "put") await put(c.store, c.obj);
    else if (c.op === "remove") await remove(c.store, c.id);
    else if (c.op === "kv") await setKV(c.key, c.val);
  } finally {
    applying = false;
  }
}

export async function initStore() {
  if (REMOTE) {
    // The computer holds the data; this device works on it directly.
    const { convs, projects, tasks, kv, hint } = await rjson("/__remote__/db");
    Object.assign(data, { convs, projects, tasks, kv });
    Object.assign(remoteInfo, hint || {});
    return;
  }
  db = await new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of STORES) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: "id" });
      if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  if (vaultOn()) await unlockScreen(); // nothing is read before the password is right
  const tx = db.transaction([...STORES, "kv"]);
  const raw = {};
  for (const s of STORES) raw[s] = await req(tx.objectStore(s).getAll());
  const keys = await req(tx.objectStore("kv").getAllKeys());
  const vals = await req(tx.objectStore("kv").getAll());
  for (const s of STORES) data[s] = await Promise.all(raw[s].map(unseal));
  for (const [i, k] of keys.entries()) data.kv[k] = await unseal(vals[i]);
  await migrateLegacy();
}

/** v1 of the app kept linear conversations in localStorage. */
async function migrateLegacy() {
  const raw = localStorage.getItem("fptchat.convs");
  if (!raw) return;
  try {
    for (const c of JSON.parse(raw)) {
      if (data.convs.some((x) => x.id === c.id)) continue;
      const conv = { id: c.id, title: c.title, model: c.model, created: c.updated, updated: c.updated, ...fromLinear(c.messages || []) };
      data.convs.push(conv);
      await put("convs", conv);
    }
    localStorage.removeItem("fptchat.convs");
  } catch (e) {
    console.error("migration failed", e);
  }
}

/** Re-save everything (after encryption was switched on or off). */
export async function rewriteAll() {
  for (const st of STORES) for (const o of data[st]) await write(st, async (s) => s.put(await seal(structuredClone(o), o.id)));
  for (const [k, v] of Object.entries(data.kv)) await write("kv", async (s) => s.put(PLAIN_KV.has(k) ? v : await seal(v), k));
}

/**
 * fn(store) may be async (encryption): it runs before the transaction opens, then its puts/deletes
 * are applied. Writes are queued so they land in the order they were made.
 */
let queue = Promise.resolve();
function write(store, fn) {
  const p = queue.then(() => doWrite(store, fn));
  queue = p.catch(() => {});
  return p;
}

async function doWrite(store, fn) {
  if (REMOTE) return;
  const ops = [];
  await fn({ put: (...a) => ops.push(["put", a]), delete: (...a) => ops.push(["delete", a]), clear: () => ops.push(["clear", []]) });
  return new Promise((res, rej) => {
    const tx = db.transaction(store, "readwrite");
    const os = tx.objectStore(store);
    for (const [op, a] of ops) os[op](...a);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
}

/** Insert or update a record in convs / projects / tasks (also updates the in-memory list). */
export function put(store, obj) {
  const list = data[store];
  if (!list.includes(obj)) {
    const i = list.findIndex((x) => x.id === obj.id);
    if (i >= 0) list[i] = obj;
    else list.push(obj);
  }
  if (REMOTE && !applying) return rjson("/__remote__/db", { op: "put", store, obj }).catch(saveFailed);
  changed({ op: "put", store, obj });
  // structuredClone drops anything non-cloneable (e.g. DOM refs) before it reaches IDB
  return write(store, async (s) => s.put(await seal(structuredClone(obj), obj.id))).catch((e) => {
    console.error(e);
    import("./ui.js").then(({ toast }) => toast("Không lưu được dữ liệu: " + e.message));
  });
}

export function remove(store, id) {
  data[store] = data[store].filter((x) => x.id !== id);
  if (REMOTE && !applying) return rjson("/__remote__/db", { op: "remove", store, id }).catch(saveFailed);
  changed({ op: "remove", store, id });
  return write(store, (s) => s.delete(id));
}

function saveFailed(e) {
  console.error(e);
  import("./ui.js").then(({ toast }) => toast("Không lưu được lên máy tính: " + e.message, 4000));
}

/** Everything that syncs to other devices (workspace folder handles stay on this device). */
export function snapshot() {
  const kv = { ...data.kv };
  if (kv.workspaces) kv.workspaces = kv.workspaces.filter((w) => w.kind !== "handle");
  return { convs: data.convs, projects: data.projects, tasks: data.tasks, kv };
}

export const getKV = (key, dflt) => (key in data.kv ? data.kv[key] : dflt);
export function setKV(key, val) {
  data.kv[key] = val;
  if (REMOTE && !applying) return rjson("/__remote__/db", { op: "kv", key, val }).catch(saveFailed);
  changed({ op: "kv", key, val });
  return write("kv", async (s) => s.put(PLAIN_KV.has(key) ? val : await seal(val), key));
}

export async function clearAll() {
  for (const s of [...STORES, "kv"]) await write(s, (st) => st.clear());
  data.convs = [];
  data.projects = [];
  data.tasks = [];
  data.kv = {};
}

export const findConv = (id) => data.convs.find((c) => c.id === id);
export const findProject = (id) => data.projects.find((p) => p.id === id);
