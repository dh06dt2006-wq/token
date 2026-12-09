// Settings → Nguồn AI: add, test and switch on/off extra AI sources (OpenAI, Claude, Gemini,
// OpenRouter, Groq, Ollama…). The main source stays in the "Kết nối" fields of Settings.
import { settings, state, saveSettings } from "../state.js";
import { el, openSheet, toast } from "../ui.js";
import { PRESETS, sources, newSourceId, kindOf, presetFor } from "../providers.js";
import { listModels, needsKey } from "../api.js";
import { NATIVE } from "../native.js";

const mask = (k) => (!k ? "" : k.length <= 10 ? k.slice(0, 2) + "••••" : k.slice(0, 5) + "••••••" + k.slice(-4));

/** Tries to list a source's models; returns a one-line verdict. */
export async function testSource(source) {
  if (!source.key && needsKey(source)) return { ok: false, text: "Chưa có API key" };
  try {
    const ids = await listModels(source);
    return { ok: true, text: `✅ Kết nối được · ${ids.length} model` };
  } catch (e) {
    return { ok: false, text: "❌ " + e.message };
  }
}

function editSource(p, done) {
  const isNew = !p;
  const preset = el("select", { class: "field" }, ...PRESETS.map((x) => el("option", { value: x.preset, text: x.name, selected: p ? p.preset === x.preset : x.preset === "openai" })));
  const name = el("input", { class: "field", placeholder: "Tên hiển thị", value: p?.name || "" });
  const base = el("input", { class: "field mono", type: "url", placeholder: "https://…/v1", value: p?.baseUrl || "" });
  const oldKey = p ? (settings.providerKeys || {})[p.id] || "" : "";
  const key = el("input", { class: "field mono", autocomplete: "off", spellcheck: false, placeholder: oldKey ? mask(oldKey) + " (để trống = giữ nguyên)" : "API key" });
  const hint = el("small", { class: "muted" });
  const out = el("p", { class: "muted small", role: "status" });
  const applyPreset = () => {
    const x = PRESETS.find((y) => y.preset === preset.value);
    if (!name.value || PRESETS.some((y) => y.name === name.value)) name.value = x.preset === "custom" ? "" : x.name;
    if (!base.value || PRESETS.some((y) => y.baseUrl === base.value)) base.value = x.baseUrl;
    hint.textContent = x.noKey ? "Chạy trên máy này, không cần API key." + (NATIVE ? "" : " Trên trình duyệt, chạy Ollama với OLLAMA_ORIGINS=*.") : x.keyHint ? "Lấy key tại " + x.keyHint : "";
  };
  preset.onchange = applyPreset;
  if (isNew) applyPreset();
  const collect = () => {
    const baseUrl = base.value.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(baseUrl)) { out.textContent = "Địa chỉ phải bắt đầu bằng https:// (hoặc http://localhost)"; return null; }
    return { id: p?.id || newSourceId(), preset: preset.value, name: name.value.trim() || new URL(baseUrl).host, baseUrl, kind: kindOf(baseUrl), enabled: p?.enabled !== false };
  };
  const form = el("form", { class: "stack" },
    el("label", {}, "Loại nguồn", preset),
    el("label", {}, "Tên", name),
    el("label", {}, "Địa chỉ API (Base URL)", base),
    el("label", {}, "API key", key, hint),
    out,
    el("div", { class: "row end wrap" },
      el("button", { class: "btn ghost", type: "button", text: "Kiểm tra", onclick: async () => {
        const s = collect();
        if (!s) return;
        out.textContent = "Đang kiểm tra…";
        out.textContent = (await testSource({ ...s, key: key.value.trim() || oldKey })).text;
      } }),
      el("button", { class: "btn primary", type: "submit", text: isNew ? "Thêm nguồn" : "Lưu" })));
  form.onsubmit = (e) => {
    e.preventDefault();
    const s = collect();
    if (!s) return;
    settings.providers = [...(settings.providers || []).filter((x) => x.id !== s.id), s];
    if (key.value.trim()) settings.providerKeys = { ...(settings.providerKeys || {}), [s.id]: key.value.trim() };
    saveSettings();
    d.close();
    done?.(s);
  };
  const d = openSheet(isNew ? "Thêm nguồn AI" : "Sửa nguồn AI", form);
}

export function openSources(onChange) {
  const box = el("div", { class: "stack source-list" });
  const changed = async () => {
    render();
    const { loadModels } = await import("../models.js");
    await loadModels(true);
    render();
    onChange?.();
  };
  const render = () => {
    box.innerHTML = "";
    const main = sources()[0];
    box.append(el("p", { class: "muted small", text: "Dùng nhiều nhà cung cấp AI cùng lúc: model của mọi nguồn hiện chung trong menu chọn model, nhóm theo nguồn. Nguồn chính sửa ở mục Kết nối trong Cài đặt." }),
      el("div", { class: "list-row" }, el("div", { class: "grow" }, el("b", { text: "⭐ " + main.name }), el("div", { class: "muted small mono", text: main.baseUrl }),
        state.modelErrors?.main ? el("div", { class: "err small", text: state.modelErrors.main }) : null)));
    for (const p of settings.providers || []) {
      const s = sources({ all: true }).find((x) => x.id === p.id);
      const status = el("div", { class: "muted small", text: s.key ? "Key: " + mask(s.key) : needsKey(s) ? "⚠️ Chưa có API key" : "Không cần key" });
      box.append(el("div", { class: "list-row" + (p.enabled === false ? " off" : "") },
        el("input", { type: "checkbox", checked: p.enabled !== false, "aria-label": "Bật nguồn " + p.name, onchange: (e) => { p.enabled = e.target.checked; saveSettings(); changed(); } }),
        el("div", { class: "grow" }, el("b", { text: p.name }), el("div", { class: "muted small mono", text: p.baseUrl }), status,
          state.modelErrors?.[p.id] ? el("div", { class: "err small", text: state.modelErrors[p.id] }) : null),
        el("button", { class: "btn ghost small", type: "button", text: "Kiểm tra", onclick: async (e) => { e.target.disabled = true; status.textContent = "Đang kiểm tra…"; status.textContent = (await testSource(s)).text; e.target.disabled = false; } }),
        el("button", { class: "btn ghost small", type: "button", text: "Sửa", onclick: () => editSource(p, changed) }),
        el("button", { class: "btn ghost small", type: "button", text: "Xoá", onclick: () => {
          if (!confirm(`Xoá nguồn “${p.name}”?`)) return;
          settings.providers = settings.providers.filter((x) => x.id !== p.id);
          const keys = { ...(settings.providerKeys || {}) };
          delete keys[p.id];
          settings.providerKeys = keys;
          if (String(settings.model).startsWith(p.id + ":")) settings.model = "";
          saveSettings();
          changed();
        } })));
    }
    box.append(el("div", { class: "row wrap" },
      el("button", { class: "btn primary", type: "button", text: "+ Thêm nguồn", onclick: () => editSource(null, changed) })),
      el("small", { class: "muted", text: "Claude dùng API riêng của Anthropic (Messages API); các nguồn còn lại dùng chuẩn OpenAI. API key lưu " + (NATIVE ? "trong kho bảo mật của hệ điều hành." : "trên trình duyệt này (mã hoá nếu bật mật khẩu bảo vệ dữ liệu).") }));
  };
  render();
  openSheet("Nguồn AI", box, { wide: true });
}

export { presetFor };
