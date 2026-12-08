// Optional data encryption ("Mật khẩu bảo vệ dữ liệu"). When it is on, every conversation, project,
// task and setting list is stored encrypted (AES-GCM 256, key derived from the password with
// PBKDF2-SHA256, 600 000 rounds, random salt), and on the web version the API keys too. Someone who
// copies the browser profile / app data folder gets only ciphertext; the app asks for the password
// at start and after it locks itself when idle. The password is never stored: forget it and the
// data cannot be recovered.
import { el } from "../ui.js";

const CFG = "fptchat.vault";
const SECRETS = "fptchat.vault.secrets";
const ITER = 600_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

let key = null; // CryptoKey while unlocked

const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export const vaultConfig = () => { try { return JSON.parse(localStorage.getItem(CFG) || "null"); } catch { return null; } };
export const vaultOn = () => !!vaultConfig();
export const unlocked = () => !!key;

async function derive(password, salt, iter) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function encryptBytes(k, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return out;
}

async function decryptBytes(k, data) {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: u8.slice(0, 12) }, k, u8.slice(12)));
}

/** Record for IndexedDB: { id, __enc } (id stays readable so records can be updated/deleted). */
export async function seal(value, id) {
  if (!key) return value;
  const box = await encryptBytes(key, enc.encode(JSON.stringify(value)));
  return id === undefined ? { __enc: box.buffer } : { id, __enc: box.buffer };
}

export async function unseal(rec) {
  if (!rec || !rec.__enc) return rec;
  if (!key) throw new Error("Dữ liệu đang khoá");
  return JSON.parse(dec.decode(await decryptBytes(key, rec.__enc)));
}

export async function tryUnlock(password) {
  const c = vaultConfig();
  if (!c) return true;
  const k = await derive(password, unb64(c.salt), c.iter);
  try {
    if (dec.decode(await decryptBytes(k, unb64(c.check))) !== "fptchat-vault") return false;
  } catch {
    return false;
  }
  key = k;
  return true;
}

/** Turn encryption on with this password (the caller then re-saves everything). */
export async function createVault(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const k = await derive(password, salt, ITER);
  const check = await encryptBytes(k, enc.encode("fptchat-vault"));
  localStorage.setItem(CFG, JSON.stringify({ v: 1, salt: b64(salt), iter: ITER, check: b64(check), idleMin: 15 }));
  key = k;
}

/** Turn encryption off (the caller then re-saves everything in the clear). */
export function dropVault() {
  localStorage.removeItem(CFG);
  localStorage.removeItem(SECRETS);
  key = null;
}

export function setIdleMinutes(min) {
  const c = vaultConfig();
  if (c) localStorage.setItem(CFG, JSON.stringify({ ...c, idleMin: Math.max(0, Number(min) || 0) }));
}

/** Web version: API keys kept encrypted instead of in plain localStorage. */
export async function saveSecrets(obj) {
  if (!key) return;
  localStorage.setItem(SECRETS, b64(await encryptBytes(key, enc.encode(JSON.stringify(obj)))));
}
export async function loadSecretsFromVault() {
  const s = localStorage.getItem(SECRETS);
  if (!s || !key) return {};
  try { return JSON.parse(dec.decode(await decryptBytes(key, unb64(s)))); } catch { return {}; }
}

/** Full-screen password prompt shown before any data is read. */
export function unlockScreen() {
  return new Promise((resolve) => {
    const input = el("input", { class: "field", type: "password", autocomplete: "current-password", placeholder: "Mật khẩu", autofocus: true });
    const err = el("p", { class: "err small" });
    const btn = el("button", { class: "btn primary", type: "submit", text: "Mở khoá" });
    const form = el("form", { class: "vault-lock stack" },
      el("img", { src: "icons/icon.svg", alt: "", width: 56, height: 56 }),
      el("h2", { text: "FPT Chat đang khoá" }),
      el("p", { class: "muted small", text: "Dữ liệu trên máy này được mã hoá. Nhập mật khẩu để mở." }),
      input, err, btn);
    let tries = 0;
    form.onsubmit = async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.textContent = "Đang kiểm tra…";
      const ok = await tryUnlock(input.value);
      btn.disabled = false;
      if (ok) { form.remove(); resolve(); return; }
      tries++;
      input.value = "";
      // Slow down guessing at the keyboard (PBKDF2 already makes each try costly offline).
      err.textContent = "Sai mật khẩu" + (tries >= 3 ? ` — chờ ${tries * 2} giây` : "");
      if (tries >= 3) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, tries * 2000); }
    };
    document.body.append(form);
    input.focus();
  });
}

/** Lock again after `idleMin` minutes without input: reload, so nothing decrypted stays in memory. */
export function startIdleLock() {
  const c = vaultConfig();
  if (!c || !c.idleMin) return;
  let t;
  const arm = () => {
    clearTimeout(t);
    t = setTimeout(() => (document.querySelector("#sendBtn.stop") ? arm() : location.reload()), c.idleMin * 60_000); // not mid-reply
  };
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart"]) addEventListener(ev, arm, { passive: true });
  arm();
}

export const lockNow = () => location.reload();

/** Settings → Mật khẩu bảo vệ dữ liệu. */
export async function openVaultSettings() {
  const { openSheet, toast } = await import("../ui.js");
  const { rewriteAll } = await import("../store.js");
  const { saveSettings } = await import("../state.js");
  const box = el("div", { class: "stack" });
  const pw = (ph) => el("input", { class: "field", type: "password", autocomplete: "new-password", placeholder: ph });
  const render = () => {
    box.innerHTML = "";
    box.append(el("p", { class: "muted small", text: "Mã hoá toàn bộ lịch sử trò chuyện, dự án, tác vụ, bộ nhớ, prompt, kỹ năng, máy chủ MCP" + (location.protocol === "fptchat:" ? "" : " và API key") + " trên máy này bằng mật khẩu của bạn (AES-256-GCM). Ai lấy được thư mục dữ liệu của trình duyệt/app cũng không đọc được nếu không có mật khẩu. ⚠️ Quên mật khẩu = mất dữ liệu, không khôi phục được." }));
    if (!vaultOn()) {
      const a = pw("Mật khẩu mới (ít nhất 8 ký tự)");
      const b = pw("Nhập lại mật khẩu");
      box.append(a, b, el("button", { class: "btn primary", type: "button", text: "Bật mã hoá", onclick: async (e) => {
        if (a.value.length < 8) return toast("Mật khẩu cần ít nhất 8 ký tự");
        if (a.value !== b.value) return toast("Hai mật khẩu không khớp");
        e.currentTarget.disabled = true;
        await createVault(a.value);
        await rewriteAll();
        saveSettings();
        toast("Đã bật mã hoá dữ liệu");
        render();
      } }));
    } else {
      const c = vaultConfig();
      const idle = el("select", { class: "field", onchange: () => { setIdleMinutes(idle.value); toast("Đã lưu — có hiệu lực lần mở sau"); } },
        ...[[0, "Không tự khoá"], [5, "5 phút"], [15, "15 phút"], [30, "30 phút"], [60, "1 giờ"]].map(([v, t]) => el("option", { value: v, text: t, selected: c.idleMin === v })));
      const cur = pw("Mật khẩu hiện tại");
      const a = pw("Mật khẩu mới (ít nhất 8 ký tự)");
      box.append(
        el("p", { text: "🔒 Đang bật mã hoá dữ liệu." }),
        el("label", { class: "stack" }, el("span", { text: "Tự khoá khi không dùng" }), idle),
        el("button", { class: "btn ghost", type: "button", text: "Khoá ngay", onclick: lockNow }),
        el("h3", { text: "Đổi mật khẩu hoặc tắt mã hoá" }), cur, a,
        el("div", { class: "row wrap" },
          el("button", { class: "btn ghost", type: "button", text: "Đổi mật khẩu", onclick: async () => {
            if (!(await tryUnlock(cur.value))) return toast("Mật khẩu hiện tại không đúng");
            if (a.value.length < 8) return toast("Mật khẩu mới cần ít nhất 8 ký tự");
            const idleMin = c.idleMin;
            await createVault(a.value);
            setIdleMinutes(idleMin);
            await rewriteAll();
            saveSettings();
            toast("Đã đổi mật khẩu");
            render();
          } }),
          el("button", { class: "btn danger", type: "button", text: "Tắt mã hoá", onclick: async () => {
            if (!(await tryUnlock(cur.value))) return toast("Mật khẩu hiện tại không đúng");
            if (!confirm("Lưu lại toàn bộ dữ liệu ở dạng không mã hoá?")) return;
            dropVault();
            await rewriteAll();
            saveSettings();
            toast("Đã tắt mã hoá dữ liệu");
            render();
          } })));
    }
  };
  render();
  openSheet("Mật khẩu bảo vệ dữ liệu", box);
}
