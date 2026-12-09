// Usage policy: which models may be used, and an admin code that locks the policy (and the usage
// limits in features/usage.js). Meant for a shared device / office setup, so staff use only the
// models the company pays for. On a phone using a computer by Remote access, the computer enforces
// the list itself (desktop/remote.js), so the phone cannot get around it.
import { settings, saveSettings, state } from "../state.js";
import { el, openSheet, toast } from "../ui.js";
import { REMOTE, remoteInfo } from "../remote-env.js";

/** Models allowed here: the computer's list on a remote phone, else this device's list. */
export function allowedList() {
  const list = REMOTE && Array.isArray(remoteInfo.allowedModels) ? remoteInfo.allowedModels : settings.allowedModels;
  return Array.isArray(list) ? list.filter(Boolean) : [];
}

export const restricted = () => allowedList().length > 0;
export const isAllowed = (model) => !restricted() || allowedList().includes(model);

/** For image / speech models: only checked when "also restrict image and voice models" is on. */
export const isAllowedAux = (model) => !(settings.allowedStrict || remoteInfo.allowedStrict) || isAllowed(model);

/** Keep only allowed names (for the model menu). */
export const filterAllowed = (models) => (restricted() ? models.filter((m) => allowedList().includes(m)) : models);

export class PolicyError extends Error {}

export function assertAllowed(model) {
  if (!isAllowed(model)) throw new PolicyError(`Model “${model}” không nằm trong danh sách được phép. Chọn model khác hoặc nhờ quản trị viên thêm vào (Cài đặt → Model được phép).`);
}

/** If the current choice is no longer allowed, switch to the first allowed model. */
export function enforceCurrentModel() {
  if (!restricted()) return false;
  let changed = false;
  if (settings.model && !isAllowed(settings.model)) { settings.model = allowedList()[0]; changed = true; }
  if (settings.compareModel && !isAllowed(settings.compareModel)) { settings.compareModel = ""; changed = true; }
  if (settings.titleModel && !isAllowed(settings.titleModel)) { settings.titleModel = ""; changed = true; }
  if (changed) saveSettings();
  return changed;
}

// ---------- admin code ----------

const enc = new TextEncoder();
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function hashPin(pin, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 200_000 }, base, 256));
}

const pinInfo = () => { try { return settings.adminPin ? JSON.parse(settings.adminPin) : null; } catch { return null; } };
export const hasAdminPin = () => !!pinInfo();

export async function checkPin(pin) {
  const p = pinInfo();
  if (!p) return true;
  const h = await hashPin(String(pin || ""), unb64(p.salt));
  const want = unb64(p.hash);
  let diff = h.length ^ want.length;
  for (let i = 0; i < h.length; i++) diff |= h[i] ^ want[i];
  return diff === 0;
}

export async function setPin(pin) {
  if (!pin) { settings.adminPin = ""; saveSettings(); return; }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  settings.adminPin = JSON.stringify({ salt: b64(salt), hash: b64(await hashPin(pin, salt)) });
  saveSettings();
}

/** Resolves true if there is no admin code, or the right one was entered. */
export function requireAdmin(title = "Cần mã quản trị") {
  if (!hasAdminPin()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let ok = false;
    const input = el("input", { class: "field", type: "password", inputmode: "numeric", autocomplete: "off", placeholder: "Mã quản trị" });
    const err = el("p", { class: "err small" });
    const form = el("form", { class: "stack", onsubmit: async (e) => {
      e.preventDefault();
      if (await checkPin(input.value)) { ok = true; d.close(); }
      else { err.textContent = "Sai mã quản trị"; input.value = ""; await new Promise((r) => setTimeout(r, 1000)); }
    } },
      el("p", { class: "muted small", text: "Phần này đã được khoá bởi quản trị viên." }),
      input, err,
      el("button", { class: "btn primary", type: "submit", text: "Mở khoá" }));
    const d = openSheet(title, form, { onClose: () => resolve(ok) });
    input.focus();
  });
}

// ---------- settings UI ----------

export async function openModelPolicy() {
  if (!(await requireAdmin())) return;
  const box = el("div", { class: "stack policy" });
  const chosen = new Set(settings.allowedModels || []);
  const render = () => {
    box.innerHTML = "";
    const all = [...new Set([...state.models, ...chosen])].sort();
    box.append(el("p", { class: "muted small", text: "Chỉ những model được tick mới hiện trong menu chọn model và được gửi tới API. Không tick model nào = cho dùng mọi model." }));
    const list = el("div", { class: "model-check-list" });
    if (!all.length) list.append(el("p", { class: "muted small", text: "Chưa tải được danh sách model: nhập API key rồi bấm “Tải lại danh sách” trong menu model, hoặc thêm tên bên dưới." }));
    for (const m of all) {
      list.append(el("label", { class: "check" },
        el("input", { type: "checkbox", checked: chosen.has(m), onchange: (e) => { e.target.checked ? chosen.add(m) : chosen.delete(m); count.textContent = label(); } }), " " + m));
    }
    const label = () => (chosen.size ? `Đang cho phép ${chosen.size} model` : "Không giới hạn");
    const count = el("b", { text: label() });
    const add = el("input", { class: "field", placeholder: "Thêm tên model…" });
    const strict = el("label", { class: "check" }, el("input", { type: "checkbox", checked: !!settings.allowedStrict, onchange: (e) => (settings.allowedStrict = e.target.checked) }), " Áp dụng cả cho model tạo ảnh và nhận giọng nói");
    const pin = el("input", { class: "field", type: "password", autocomplete: "new-password", placeholder: hasAdminPin() ? "Mã mới (để trống = giữ nguyên)" : "Đặt mã quản trị (tuỳ chọn, ít nhất 4 ký tự)" });
    box.append(count, list,
      el("div", { class: "row" }, add, el("button", { class: "btn ghost", type: "button", text: "Thêm", onclick: () => { if (add.value.trim()) { chosen.add(add.value.trim()); render(); } } })),
      el("div", { class: "row wrap" },
        el("button", { class: "btn ghost", type: "button", text: "Chọn tất cả", onclick: () => { all.forEach((m) => chosen.add(m)); render(); } }),
        el("button", { class: "btn ghost", type: "button", text: "Bỏ chọn tất cả", onclick: () => { chosen.clear(); render(); } })),
      strict,
      el("h3", { text: "Mã quản trị" }),
      el("p", { class: "muted small", text: "Khi có mã, muốn sửa danh sách model hoặc hạn mức sử dụng phải nhập mã. Phù hợp khi giao máy cho nhân viên/con em dùng." }),
      pin,
      hasAdminPin() && el("button", { class: "btn ghost", type: "button", text: "Bỏ mã quản trị", onclick: async () => { await setPin(""); toast("Đã bỏ mã quản trị"); render(); } }),
      el("div", { class: "row end" }, el("button", { class: "btn primary", type: "button", text: "Lưu", onclick: async () => {
        if (pin.value && pin.value.length < 4) return toast("Mã quản trị cần ít nhất 4 ký tự");
        settings.allowedModels = [...chosen];
        if (pin.value) await setPin(pin.value);
        saveSettings();
        enforceCurrentModel();
        (await import("../models.js")).updateModelLabels();
        toast(chosen.size ? `Đã giới hạn còn ${chosen.size} model` : "Đã bỏ giới hạn model");
        d.close();
      } })));
  };
  render();
  const d = openSheet("Model được phép", box, { wide: true });
}
