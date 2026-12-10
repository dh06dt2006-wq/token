// Settings sheet.
import { settings, saveSettings, state, DEFAULT_BASE } from "./state.js";
import { data, put, clearAll } from "./store.js";
import { apiFetch } from "./api.js";
import { $, el, openSheet, toast, download } from "./ui.js";
import { NATIVE, PLATFORM, native } from "./native.js";
import { REMOTE } from "./remote-env.js";
import { loadModels } from "./models.js";
import { openMemory } from "./features/memory.js";
import { manageStyles } from "./features/styles.js";
import { managePrompts } from "./features/prompts.js";
import { newChat } from "./chat.js";
import { renderSidebar } from "./sidebar.js";
import { syncNative } from "./features/scheduler.js";

const field = (label, input, hint) => el("label", {}, label, input, hint && el("small", { class: "muted", text: hint }));
/** "sk-abcd••••••wxyz": enough to recognise a saved key without showing it. */
export function maskKey(k) {
  if (!k) return "";
  if (k.length <= 10) return k.slice(0, 2) + "•".repeat(6) + k.slice(-2);
  return k.slice(0, 6) + "•".repeat(8) + k.slice(-4);
}

/** Secret input that shows a saved value masked; typing replaces it. `.secret()` returns the value to keep. */
function secretInput(saved, placeholder) {
  const masked = maskKey(saved);
  const input = el("input", { class: "field mono", type: "text", autocomplete: "off", spellcheck: false, placeholder, value: masked });
  // Editing a masked value makes no sense: start from empty.
  input.addEventListener("focus", () => { if (masked && input.value === masked) input.select(); });
  input.addEventListener("beforeinput", () => { if (masked && input.value === masked) input.value = ""; });
  input.secret = () => (masked && input.value === masked ? saved : input.value.trim());
  return input;
}

const check = (label, key, onChange) => el("label", { class: "check" },
  el("input", { type: "checkbox", checked: !!settings[key], onchange: (e) => { settings[key] = e.target.checked; onChange?.(e.target.checked); } }), " " + label);

export function openSettings() {
  const key = secretInput(settings.apiKey, "sk-…");
  const base = el("input", { class: "field", type: "url", placeholder: DEFAULT_BASE, value: settings.baseUrl });
  const system = el("textarea", { class: "field", rows: 4, placeholder: "Bạn là một trợ lý hữu ích, trả lời bằng tiếng Việt." });
  system.value = settings.system;
  const tempOut = el("output", { text: settings.temperature });
  const temp = el("input", { type: "range", min: 0, max: 2, step: 0.1, value: settings.temperature, oninput: (e) => (tempOut.textContent = e.target.value) });
  const max = el("input", { class: "field", type: "number", min: 1, placeholder: "mặc định", value: settings.maxTokens });
  const titleModel = el("input", { class: "field", list: "modelDatalist", placeholder: "(dùng model đang chat)", value: settings.titleModel });
  const tavily = secretInput(settings.tavilyKey, "tvly-…");
  const ghToken = secretInput(settings.githubToken, "github_pat_…");
  const ghOut = el("small", { class: "muted", role: "status" });
  const toolRounds = el("input", { class: "field", type: "number", min: 5, max: 50, value: settings.toolRounds ?? 20 });
  const subMax = el("input", { class: "field", type: "number", min: 1, max: 6, value: settings.subagentMax ?? 3 });
  const subModel = el("input", { class: "field mono", placeholder: "(model đang chat)", value: settings.subagentModel || "", spellcheck: false, autocomplete: "off" });
  const voiceLang = el("select", { class: "field" },
    ...[["vi-VN", "Tiếng Việt"], ["en-US", "English (US)"], ["en-GB", "English (UK)"], ["ja-JP", "日本語"], ["ko-KR", "한국어"], ["zh-CN", "中文"], ["fr-FR", "Français"]]
      .map(([v, t]) => el("option", { value: v, text: t, selected: settings.voiceLang === v })));
  const fetchProxy = el("input", { class: "field", type: "url", placeholder: "https://<worker>.workers.dev", value: settings.fetchProxy });
  const imageModel = el("input", { class: "field", list: "modelDatalist", placeholder: "(tắt)", value: settings.imageModel });
  const sttModel = el("input", { class: "field", list: "modelDatalist", placeholder: "(tắt)", value: settings.sttModel });
  const testOut = el("p", { class: "muted small" });

  const read = () => {
    settings.apiKey = key.secret();
    settings.baseUrl = base.value.trim() || DEFAULT_BASE;
    settings.system = system.value;
    settings.temperature = Number(temp.value);
    settings.maxTokens = max.value;
    settings.titleModel = titleModel.value.trim();
    settings.tavilyKey = tavily.secret();
    settings.githubToken = ghToken.secret();
    settings.toolRounds = Math.min(50, Math.max(5, Number(toolRounds.value) || 20));
    settings.subagentMax = Math.min(6, Math.max(1, Number(subMax.value) || 3));
    settings.subagentModel = subModel.value.trim();
    settings.voiceLang = voiceLang.value;
    settings.fetchProxy = fetchProxy.value.trim();
    settings.imageModel = imageModel.value.trim();
    settings.sttModel = sttModel.value.trim();
  };
  const test = async () => {
    read();
    testOut.textContent = "Đang kiểm tra…";
    try {
      const r = await apiFetch("/models");
      testOut.textContent = r.ok ? `✅ Kết nối OK (HTTP ${r.status})` : `⚠️ HTTP ${r.status}: ${(await r.text()).slice(0, 200)}` + (r.status === 401 || r.status === 403 ? " — API key sai hoặc hết hạn." : r.status === 404 ? " — sai Base URL (thường phải kết thúc bằng /v1)." : "");
      if (r.ok) { saveSettings(); loadModels(true); }
    } catch (e) {
      testOut.textContent = "❌ " + e.message;
    }
  };
  const importInput = el("input", { type: "file", accept: "application/json,.json", hidden: true, onchange: (e) => importData(e.target.files[0]) });

  const vaultBtn = !REMOTE && el("button", { class: "btn ghost", type: "button", text: "🔒 Mật khẩu bảo vệ dữ liệu (mã hoá trên máy)…", onclick: async () => (await import("./features/vault.js")).openVaultSettings() });
  const webSec = !NATIVE && !REMOTE && el("section", {}, el("h3", { text: "Bảo mật" }), vaultBtn,
    el("small", { class: "muted", text: "Không bật: lịch sử và API key nằm không mã hoá trong bộ nhớ của trình duyệt này." }));
  const nativeSec = NATIVE && el("section", {},
    el("h3", { text: "Bảo mật & thiết bị" }),
    PLATFORM !== "windows" && check(PLATFORM === "ios" ? "Khoá app bằng Face ID / Touch ID / mật mã" : "Khoá app bằng Touch ID / mật khẩu", "lockOn"),
    PLATFORM === "ios" && check("Rung phản hồi", "haptics"),
    vaultBtn,
    PLATFORM === "windows" && el("button", { class: "btn ghost", type: "button", text: "📡 Truy cập từ xa (điện thoại, máy khác)…", onclick: async () => (await import("./features/remote.js")).openRemoteHost() }),
    (PLATFORM === "macos" || PLATFORM === "windows") && el("button", { class: "btn ghost", type: "button", text: "Mở cùng máy (khởi động cùng hệ điều hành)…", onclick: async () => toast((await native("toggleLoginItem")) ? "Đã bật mở cùng máy" : "Đã tắt mở cùng máy") }),
    el("small", { class: "muted", text: PLATFORM === "windows" ? "API key được mã hoá bằng Windows DPAPI, không nằm trong bộ nhớ web." : "API key được lưu trong Keychain của Apple, không nằm trong bộ nhớ web." }));
  const remoteSec = REMOTE && el("section", {},
    el("h3", { text: "Truy cập từ xa" }),
    el("p", { class: "muted small", text: `Đang dùng Luna của máy tính ${state.remoteHost || ""}: lịch sử, workspace, MCP và API key nằm trên máy tính. Để trống API key ở đây là được.` }),
    el("button", { class: "btn ghost", type: "button", text: "Ngắt ghép đôi thiết bị này", onclick: async () => {
      if (!confirm("Xoá mã truy cập trên thiết bị này? Muốn dùng lại phải quét mã QR và được máy tính cho phép.")) return;
      (await import("./remote-env.js")).forgetRemoteToken();
      location.reload();
    } }));

  const form = el("form", { class: "stack settings", method: "dialog" },
    remoteSec,
    webSec,
    el("section", {},
      el("h3", { text: "Kết nối" }),
      field("API Key", el("div", { class: "row" }, key, settings.apiKey && el("button", { type: "button", class: "btn ghost", text: "Đổi", onclick: () => { key.value = ""; key.focus(); } })),
        (settings.apiKey ? "Key đã lưu chỉ hiện phần đầu và cuối. Bấm Đổi để nhập key mới. " : "") + (NATIVE ? (PLATFORM === "windows" ? "Lưu mã hoá (Windows DPAPI) trên máy này." : "Lưu trong Keychain trên thiết bị này.") : "Chỉ lưu trên trình duyệt này, chỉ gửi tới API.")),
      field("Base URL", base, NATIVE ? null : "Nếu trình duyệt báo lỗi CORS, đổi sang URL của proxy (xem README)."),
      el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "Kiểm tra kết nối", onclick: test }),
        el("button", { type: "button", class: "btn ghost", text: `🌐 Nguồn AI khác (${(settings.providers || []).length})…`, onclick: async () => { read(); saveSettings(); (await import("./features/sources.js")).openSources(); } })),
      testOut),
    el("section", {},
      el("h3", { text: "Trả lời" }),
      field("System prompt (áp dụng cho mọi cuộc trò chuyện)", system),
      el("div", { class: "grid2" }, el("label", {}, "Temperature ", tempOut, temp), field("Max tokens", max)),
      check("Tự đặt tiêu đề cuộc trò chuyện", "autoTitle"),
      field("Model đặt tiêu đề", titleModel, "Nên dùng model nhỏ, rẻ, nhanh."),
      check("Nhấn Enter để gửi (Shift+Enter xuống dòng)", "enterToSend"),
      field("Ngôn ngữ nhập bằng giọng nói", voiceLang, "Ngôn ngữ bạn nói khi bấm micro, không phụ thuộc ngôn ngữ của máy."),
      el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "🔊 Giọng đọc tiếng Việt…", onclick: async () => (await import("./features/voice.js")).openVoiceSettings() }),
        el("button", { type: "button", class: "btn ghost", text: "🔒 Model được phép…", onclick: async () => (await import("./features/policy.js")).openModelPolicy() }),
        el("button", { type: "button", class: "btn ghost", text: "📊 Thống kê & hạn mức…", onclick: async () => (await import("./features/usage.js")).openUsage() })),
      el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "🧠 Bộ nhớ…", onclick: openMemory }),
        el("button", { type: "button", class: "btn ghost", text: "🎨 Phong cách…", onclick: manageStyles }),
        el("button", { type: "button", class: "btn ghost", text: "/ Thư viện prompt…", onclick: managePrompts })),
      !REMOTE && el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "🔄 Đồng bộ iPhone ↔ Mac…", onclick: async () => (await import("./features/sync.js")).openSyncSettings() }))),
    el("section", {},
      el("h3", { text: "Công cụ" }),
      check("Cho phép AI dùng công cụ (máy tính, ngày giờ, tìm kiếm, đọc web, ghi nhớ, lên lịch…) nếu model hỗ trợ", "toolsOn"),
      check("Cho phép AI chia việc lớn cho nhiều subagent chạy song song", "subagentsOn"),
      NATIVE && PLATFORM === "ios" && !REMOTE && el("div", {},
        check("Tiếp tục trả lời khi Luna chạy nền (khoá máy, chuyển app)", "bgKeepAlive"),
        el("small", { class: "muted", text: "Trong lúc đang trả lời, Luna phát một âm thanh im lặng (không ngắt nhạc của bạn) để iOS không dừng app; tự tắt khi xong và báo thông báo. Tốn pin hơn một chút trong lúc chờ. Nếu iOS vẫn dừng app, phần còn lại của câu trả lời được iOS tải nốt ở nền." })),
      el("div", { class: "row wrap" },
        field("Số lượt dùng công cụ tối đa cho mỗi câu trả lời", toolRounds, "5–50 (mặc định 20). Hết lượt, Luna yêu cầu model trả lời luôn từ những gì đã tìm được."),
        field("Số subagent chạy cùng lúc", subMax, "1–6. Nhiều hơn thì nhanh hơn nhưng tốn token và dễ chạm giới hạn tốc độ của API."),
        field("Model cho subagent", subModel, "Để trống = dùng model đang chat. Có thể chọn model rẻ/nhanh hơn.")),
      el("div", { class: "row wrap" },
        el("button", { type: "button", class: "btn ghost", text: "⭐ Kỹ năng…", onclick: async () => (await import("./features/skills.js")).manageSkills() }),
        el("button", { type: "button", class: "btn ghost", text: "🔌 Máy chủ MCP…", onclick: async () => (await import("./features/mcp.js")).manageMcp() }),
        el("button", { type: "button", class: "btn ghost", text: "📁 Workspace…", onclick: async () => (await import("./features/workspace.js")).manageWorkspaces() })),
      field("Tavily API key (tìm kiếm web)", tavily, "Miễn phí 1.000 lượt/tháng tại tavily.com."),
      el("label", {}, "GitHub token (workspace GitHub)", ghToken,
        el("small", { class: "muted", text: "Tạo tại github.com/settings/personal-access-tokens → Fine-grained token → chọn repo → quyền Contents: Read and write (thêm Pull requests: Read and write để tạo PR). Sau đó: nút 📁 cạnh ô nhập → Kết nối repo GitHub." }),
        el("div", { class: "row" }, el("button", { type: "button", class: "btn ghost small", text: "Kiểm tra token", onclick: async () => {
          ghOut.textContent = "Đang kiểm tra…";
          try { ghOut.textContent = "✅ Đăng nhập là " + (await (await import("./features/github.js")).whoAmI(ghToken.secret())); } catch (e) { ghOut.textContent = "❌ " + e.message; }
        } }), ghOut)),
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
        !REMOTE && el("button", { type: "button", class: "btn danger", text: "Xoá tất cả", onclick: async () => {
          if (!confirm("Xoá toàn bộ cuộc trò chuyện, dự án, tác vụ, bộ nhớ?")) return;
          await clearAll();
          newChat();
          renderSidebar();
          syncNative();
          d.close();
        } }))),
    el("div", { class: "row sticky-foot" }, el("button", { type: "submit", class: "btn primary", text: "Lưu" })));

  form.addEventListener("submit", () => {
    const changed = key.secret() !== settings.apiKey || base.value.trim() !== settings.baseUrl;
    read();
    saveSettings();
    toast("Đã lưu cài đặt");
    if (changed || !state.models.length) loadModels(false);
  });
  const d = openSheet("Cài đặt", form, { wide: true });
}

function exportData() {
  // A backup file gets copied around: no secrets (MCP tokens) and no folder access in it.
  const kv = { ...data.kv };
  if (Array.isArray(kv.mcpServers)) kv.mcpServers = kv.mcpServers.map(({ token, ...s }) => s);
  delete kv.workspaces;
  download(`fpt-chat-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify({ version: 2, convs: data.convs, projects: data.projects, tasks: data.tasks, kv }, null, 1), "application/json");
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
    for (const [k, v] of Object.entries(j.kv || {})) {
      if (getKV(k) != null || k === "workspaces") continue;
      // MCP servers from a file start switched off: the user turns on the ones they trust.
      await setKV(k, k === "mcpServers" && Array.isArray(v) ? v.map((x) => ({ ...x, enabled: false })) : v);
    }
    renderSidebar();
    toast(`Đã nhập ${n} cuộc trò chuyện` + ((j.tasks || []).length ? " (tác vụ nhập vào ở trạng thái tạm dừng)" : ""));
  } catch (e) {
    toast("File không hợp lệ: " + e.message, 4000);
  }
}
