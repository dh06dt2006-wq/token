// Persistent storage in IndexedDB (localStorage tops out at ~5 MB, too small once images are attached).
// Everything is loaded into memory at start-up; writes go straight through.
import { fromLinear } from "./tree.js";

const DB_NAME = "fptchat";
const STORES = ["convs", "projects", "tasks"];
let db;

export const data = { convs: [], projects: [], tasks: [], kv: {} };

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function initStore() {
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
  const tx = db.transaction([...STORES, "kv"]);
  for (const s of STORES) data[s] = await req(tx.objectStore(s).getAll());
  const keys = await req(tx.objectStore("kv").getAllKeys());
  const vals = await req(tx.objectStore("kv").getAll());
  keys.forEach((k, i) => (data.kv[k] = vals[i]));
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

function write(store, fn) {
  return new Promise((res, rej) => {
    const tx = db.transaction(store, "readwrite");
    fn(tx.objectStore(store));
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
  // structuredClone drops anything non-cloneable (e.g. DOM refs) before it reaches IDB
  return write(store, (s) => s.put(structuredClone(obj))).catch((e) => {
    console.error(e);
    import("./ui.js").then(({ toast }) => toast("Không lưu được dữ liệu: " + e.message));
  });
}

export function remove(store, id) {
  data[store] = data[store].filter((x) => x.id !== id);
  return write(store, (s) => s.delete(id));
}

export const getKV = (key, dflt) => (key in data.kv ? data.kv[key] : dflt);
export function setKV(key, val) {
  data.kv[key] = val;
  return write("kv", (s) => s.put(val, key));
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
