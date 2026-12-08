// Settings sheet.
import { settings, saveSettings, state, DEFAULT_BASE } from "./state.js";
import { data, put, clearAll } from "./store.js";
import { apiFetch } from "./api.js";
import { $, el, openSheet, toast, download } from "./ui.js";
import { NATIVE, PLATFORM, native } from "./native.js";
import { loadModels } from "./models.js";
import { openMemory } from "./features/memory.js";
import { manageStyles } from "./features/styles.js";
import { managePrompts } from "./features/prompts.js";
import { newChat } from "./chat.js";
import { renderSidebar } from "./sidebar.js";
import { syncNative } from "./features/scheduler.js";

const field = (label, input, hint) => el("label", {}, label, input, hint && el("small", { class: "muted", text: hint }));
const check = (label, key, onChange) => el("label", { class: "check" },
  el("input", { type: "checkbox", checked: !!settings[key], onchange: (e) => { settings[key] = e.target.checked; onChange?.(e.target.checked); } }), " " + label);

export function openSettings() {
  const key = el("input", { class: "field", type: "password", autocomplete: "off", placeholder: "sk-…", value: settings.apiKey });
  const base = el("input", { class: "field", type: "url", placeholder: DEFAULT_BASE, value: settings.baseUrl });
  const system = el("textarea", { class: "field", rows: 4, placeholder: "Bạn là một trợ lý hữu ích, trả lời bằng tiếng Việt." });
  system.value = settings.system;
  const tempOut = el("output", { text: settings.temperature });
  const temp = el("input", { type: "range", min: 0, max: 2, step: 0.1, value: settings.temperature, oninput: (e) => (tempOut.textContent = e.target.value) });
  const max = el("input", { class: "field", type: "number", min: 1, placeholder: "mặc định", value: settings.maxTokens });
  const titleModel = el("input", { class: "field", list: "modelDatalist", placeholder: "(dùng model đang chat)", value: settings.titleModel });
  const tavily = el("input", { class: "field", type: "password", autocomplete: "off", placeholder: "tvly-…", value: settings.tavilyKey });
  const fetchProxy = el("input", { class: "field", type: "url", placeholder: "https://<worker>.workers.dev", value: settings.fetchProxy });
  const imageModel = el("input", { class: "field", list: "modelDatalist", placeholder: "(tắt)", value: settings.imageModel });
  const sttModel = el("input", { class: "field", list: "modelDatalist", placeholder: "(tắt)", value: settings.sttModel });
  const testOut = el("p", { class: "muted small" });

  const read = () => {
    settings.apiKey = key.value.trim();
    settings.baseUrl = base.value.trim() || DEFAULT_BASE;
    settings.system = system.value;
    settings.temperature = Number(temp.value);
    settings.maxTokens = max.value;
    settings.titleModel = titleModel.value.trim();
    settings.tavilyKey = tavily.value.trim();
    settings.fetchProxy = fetchProxy.value.trim();
    settings.imageModel = imageModel.value.trim();
    settings.sttModel = sttModel.value.trim();
  };
  const test = async () => {
    read();
    testOut.textContent = "Đang kiểm tra…";
    try {
      const r = await apiFetch("/models");
      testOut.textContent = r.ok ? `✅ Kết nối OK (HTTP ${r.status})` : `⚠️ HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`;
      if (r.ok) { saveSettings(); loadModels(true); }
    } catch (e) {
      testOut.textContent = "❌ " + e.message + (NATIVE ? " — kiểm tra mạng và Base URL." : " — có thể do CORS, hãy dùng proxy hoặc app iOS/macOS/Windows (xem README).");
    }
  };
  const importInput = el("input", { type: "file", accept: "application/json,.json", hidden: true, onchange: (e) => importData(e.target.files[0]) });

  const nativeSec = NATIVE && el("section", {},
    el("h3", { text: "Bảo mật & thiết bị" }),
    PLATFORM !== "windows" && check(PLATFORM === "ios" ? "Khoá app bằng Face ID / Touch ID / mật mã" : "Khoá app bằng Touch ID / mật khẩu", "lockOn"),
    PLATFORM === "ios" && check("Rung phản hồi", "haptics"),
    (PLATFORM === "macos" || PLATFORM === "windows") && el("button", { class: "btn ghost", type: "button", text: "Mở cùng máy (khởi động cùng hệ điều hành)…", onclick: async () => toast((await native("toggleLoginItem")) ? "Đã bật mở cùng máy" : "Đã tắt mở cùng máy") }),
    el("small", { class: "muted", text: "API key được lưu trong Keychain của Apple, không nằm trong bộ nhớ web." }));

  const form = el("form", { class: "stack settings", method: "dialog" },
    el("section", {},
      el("h3", { text: "Kết nối" }),
      field("API Key", el("div", { class: "row" }, key, el("button", { type: "button", class: "btn ghost", text: "Hiện", onclick: (e) => { key.type = key.type === "password" ? "text" : "password"; e.target.textContent = key.type === "password" ? "Hiện" : "Ẩn"; } })),
        NATIVE ? (PLATFORM === "windows" ? "Lưu mã hoá (Windows DPAPI) trên máy này." : "Lưu trong Keychain trên thiết bị này.") : "Chỉ lưu trên trình duyệt này, chỉ gửi tới API."),
      field("Base URL", base, NATIVE ? null : "Nếu trình duyệt báo lỗi CORS, đổi sang URL của proxy (xem README)."),
      el("div", { class: "row" }, el("button", { type: "button", class: "btn ghost", text: "Kiểm tra kết nối", onclick: test })), testOut),
    el("section", {},
      el("h3", { text: "Trả lời" }),
      field("System prompt (áp dụng cho mọi cuộc trò chuyện)", system),
      el("div", { class: "grid2" }, el("label", {}, "Temperature ", tempOut, temp), field("Max tokens", max)),
      check("Tự đặt tiêu đề cuộc trò chuyện", "autoTitle"),
      field("Model đặt tiêu đề", titleModel, "Nên dùng model nhỏ, rẻ, nhanh."),
      check("Nhấn Enter để gửi (Shift+Enter xuống dòng)", "enterToSend"),
      el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "🧠 Bộ nhớ…", onclick: openMemory }),
        el("button", { type: "button", class: "btn ghost", text: "🎨 Phong cách…", onclick: manageStyles }),
        el("button", { type: "button", class: "btn ghost", text: "/ Thư viện prompt…", onclick: managePrompts }))),
    el("section", {},
      el("h3", { text: "Công cụ" }),
      check("Cho phép AI dùng công cụ (máy tính, ngày giờ, tìm kiếm, đọc web, ghi nhớ, lên lịch…) nếu model hỗ trợ", "toolsOn"),
      field("Tavily API key (tìm kiếm web)", tavily, "Miễn phí 1.000 lượt/tháng tại tavily.com."),
      !NATIVE && field("Proxy đọc trang web", fetchProxy, "Trên trình duyệt cần proxy (proxy/worker.js) để đọc web. App iOS/macOS/Windows không cần."),
      field("Model tạo ảnh", imageModel, "Dùng cho lệnh /anh và công cụ tạo ảnh (endpoint /images/generations)."),
      (!NATIVE || PLATFORM === "windows") && field("Model nhận giọng nói", sttModel, "Dùng khi trình duyệt không có sẵn nhận giọng nói (/audio/transcriptions).")),
    nativeSec,
    el("section", {},
      el("h3", { text: "Dữ liệu" }),
      el("p", { class: "muted small", text: `${data.convs.length} cuộc trò chuyện · ${data.projects.length} dự án · ${data.tasks.length} tác vụ` }),
      el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "Xuất dữ liệu", onclick: exportData }),
        el("button", { type: "button", class: "btn ghost", text: "Nhập dữ liệu", onclick: () => importInput.click() }), importInput,
        el("button", { type: "button", class: "btn danger", text: "Xoá tất cả", onclick: async () => {
          if (!confirm("Xoá toàn bộ cuộc trò chuyện, dự án, tác vụ, bộ nhớ?")) return;
          await clearAll();
          newChat();
          renderSidebar();
          syncNative();
          d.close();
        } }))),
    el("div", { class: "row sticky-foot" }, el("button", { type: "submit", class: "btn primary", text: "Lưu" })));

  form.addEventListener("submit", () => {
    const changed = key.value.trim() !== settings.apiKey || base.value.trim() !== settings.baseUrl;
    read();
    saveSettings();
    toast("Đã lưu cài đặt");
    if (changed || !state.models.length) loadModels(false);
  });
  const d = openSheet("Cài đặt", form, { wide: true });
}

function exportData() {
  download(`fpt-chat-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify({ version: 2, convs: data.convs, projects: data.projects, tasks: data.tasks, kv: data.kv }, null, 1), "application/json");
}

async function importData(file) {
  if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    let n = 0;
    const { fromLinear } = await import("./tree.js");
    for (const c of j.convs || []) {
      const conv = c.nodes ? c : { id: c.id, title: c.title, model: c.model, created: c.updated, updated: c.updated, ...fromLinear(c.messages || []) };
      if (!data.convs.some((x) => x.id === conv.id)) { await put("convs", conv); n++; }
    }
    for (const p of j.projects || []) if (!data.projects.some((x) => x.id === p.id)) await put("projects", p);
    for (const t of j.tasks || []) if (!data.tasks.some((x) => x.id === t.id)) await put("tasks", { ...t, enabled: false });
    const { setKV, getKV } = await import("./store.js");
    for (const [k, v] of Object.entries(j.kv || {})) if (getKV(k) == null) await setKV(k, v);
    renderSidebar();
    toast(`Đã nhập ${n} cuộc trò chuyện` + ((j.tasks || []).length ? " (tác vụ nhập vào ở trạng thái tạm dừng)" : ""));
  } catch (e) {
    toast("File không hợp lệ: " + e.message, 4000);
  }
}
