// Response styles (like Claude's "Styles"): an instruction appended to the system prompt.
import { settings, saveSettings } from "../state.js";
import { getKV, setKV } from "../store.js";
import { el, uid, openSheet, actionMenu, promptText, ICON, $ } from "../ui.js";

export const BUILTIN_STYLES = [
  { id: "normal", name: "Bình thường", prompt: "" },
  { id: "concise", name: "Ngắn gọn", prompt: "Trả lời ngắn gọn, đi thẳng vào trọng tâm. Bỏ phần mở đầu và kết luận thừa. Ưu tiên gạch đầu dòng." },
  { id: "explanatory", name: "Giải thích kỹ", prompt: "Giải thích chi tiết, từng bước, như một người thầy kiên nhẫn. Nêu lý do, ví dụ minh hoạ và các lỗi thường gặp." },
  { id: "formal", name: "Trang trọng", prompt: "Dùng văn phong trang trọng, chuyên nghiệp, rõ ràng, phù hợp văn bản công việc." },
  { id: "friendly", name: "Thân thiện", prompt: "Dùng giọng văn thân thiện, gần gũi, tự nhiên như trò chuyện với bạn bè." },
];

export const customStyles = () => getKV("styles", []);
export const allStyles = () => [...BUILTIN_STYLES, ...customStyles()];
export const currentStyle = () => allStyles().find((s) => s.id === settings.styleId) || BUILTIN_STYLES[0];

export function updateStyleChip() {
  const s = currentStyle();
  const chip = $("#styleBtn");
  if (chip) {
    chip.classList.toggle("active", s.id !== "normal");
    chip.title = "Phong cách: " + s.name;
    chip.querySelector("span").textContent = s.id === "normal" ? "" : s.name;
  }
}

export function openStyleMenu() {
  actionMenu("Phong cách trả lời", [
    ...allStyles().map((s) => ({
      label: s.name,
      checked: s.id === settings.styleId,
      onClick: () => {
        settings.styleId = s.id;
        saveSettings();
        updateStyleChip();
      },
    })),
    { label: "Quản lý phong cách…", icon: ICON.edit, onClick: manageStyles },
  ]);
}

export function manageStyles() {
  const box = el("div", { class: "stack" });
  const render = () => {
    box.innerHTML = "";
    const list = customStyles();
    if (!list.length) box.append(el("p", { class: "muted", text: "Chưa có phong cách tự tạo." }));
    for (const s of list) {
      box.append(el("div", { class: "list-row" },
        el("div", { class: "grow" }, el("b", { text: s.name }), el("div", { class: "muted small clamp", text: s.prompt })),
        el("button", { class: "icon-btn", html: ICON.edit, title: "Sửa", onclick: () => edit(s) }),
        el("button", { class: "icon-btn", html: ICON.trash, title: "Xoá", onclick: () => { setKV("styles", customStyles().filter((x) => x.id !== s.id)); render(); } })));
    }
    box.append(el("button", { class: "btn full", text: "+ Thêm phong cách", onclick: () => edit() }));
  };
  const edit = async (s) => {
    const name = await promptText("Tên phong cách", s?.name || "");
    if (!name) return;
    const prompt = await promptText("Hướng dẫn cho AI", s?.prompt || "", { multiline: true, placeholder: "Ví dụ: Trả lời như một chuyên gia marketing, kèm số liệu…" });
    if (prompt == null) return;
    const list = customStyles().filter((x) => x.id !== s?.id);
    list.push({ id: s?.id || "c_" + uid(), name, prompt });
    await setKV("styles", list);
    render();
  };
  render();
  openSheet("Phong cách tự tạo", box);
}
