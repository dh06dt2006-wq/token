// Model picker (+ "compare with" second model).
import { settings, state, saveSettings } from "./state.js";
import { REMOTE } from "./remote-env.js";
import { refreshModels } from "./api.js";
import { put } from "./store.js";
import { $, el, openSheet, toast } from "./ui.js";

export function updateModelLabels() {
  $("#modelName").textContent = settings.model || "Chọn model";
  const cmp = settings.compareModel && settings.compareModel !== settings.model;
  $("#modelChip").textContent = cmp ? `${settings.model} ⇄ ${settings.compareModel}` : settings.model || "";
  $("#modelChip").classList.toggle("compare", !!cmp);
  const dl = $("#modelDatalist");
  dl.innerHTML = "";
  for (const m of state.models) dl.append(el("option", { value: m }));
}

export async function loadModels(showToast) {
  if (!settings.apiKey && !REMOTE) return;
  try {
    const list = await refreshModels();
    if (!settings.model && list.length) {
      settings.model = list[0];
      saveSettings();
    }
    updateModelLabels();
    if (showToast) toast(`Đã tải ${list.length} model`);
  } catch (e) {
    if (showToast) toast("Không tải được danh sách model: " + e.message, 4000);
  }
}

/** mode "main" picks the chat model, "compare" picks the second model for side-by-side answers. */
export function openModelSheet(mode = "main") {
  const filter = el("input", { class: "search", type: "search", placeholder: "Lọc model…" });
  const list = el("div", { class: "model-list", role: "listbox" });
  const custom = el("input", { class: "field", placeholder: "Hoặc nhập tên model…" });
  const current = mode === "compare" ? settings.compareModel : settings.model;
  const choose = (m) => {
    if (mode === "compare") settings.compareModel = m;
    else {
      settings.model = m;
      if (state.current && !state.current.taskId) { state.current.model = m; put("convs", state.current); }
    }
    saveSettings();
    updateModelLabels();
    d.close();
  };
  const render = () => {
    const q = filter.value.toLowerCase();
    list.innerHTML = "";
    const items = state.models.filter((m) => m.toLowerCase().includes(q));
    if (!items.length) list.append(el("p", { class: "muted", text: state.models.length ? "Không có model khớp." : "Chưa có danh sách model. Nhập API key trong Cài đặt rồi bấm “Tải lại”, hoặc gõ tên model bên dưới." }));
    for (const m of items) list.append(el("button", { class: "model-opt" + (m === current ? " sel" : ""), text: m, onclick: () => choose(m) }));
  };
  filter.oninput = render;
  render();
  const body = el("div", { class: "stack" },
    mode === "compare" && el("p", { class: "muted small", text: "Mỗi tin nhắn sẽ được gửi cho cả hai model, hiển thị cạnh nhau để bạn chọn câu trả lời tốt hơn." }),
    filter, list,
    el("div", { class: "row" }, custom, el("button", { class: "btn", text: "Dùng", onclick: () => custom.value.trim() && choose(custom.value.trim()) })),
    el("div", { class: "row" },
      el("button", { class: "btn ghost", text: "↻ Tải lại danh sách", onclick: async () => { await loadModels(true); render(); } }),
      mode === "main"
        ? el("button", { class: "btn ghost", text: settings.compareModel ? "⇄ Tắt so sánh" : "⇄ So sánh 2 model", onclick: () => {
            if (settings.compareModel) { settings.compareModel = ""; saveSettings(); updateModelLabels(); d.close(); }
            else { d.close(); openModelSheet("compare"); }
          } })
        : el("button", { class: "btn ghost", text: "Huỷ so sánh", onclick: () => { settings.compareModel = ""; saveSettings(); updateModelLabels(); d.close(); } })));
  const d = openSheet(mode === "compare" ? "So sánh với model" : "Chọn model", body);
  if (!state.models.length) loadModels(false).then(render);
}
