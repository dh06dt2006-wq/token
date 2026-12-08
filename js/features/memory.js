// Memory: facts about the user that are added to every conversation's system prompt.
import { settings, saveSettings } from "../state.js";
import { getKV, setKV } from "../store.js";
import { el, uid, openSheet, toast, ICON } from "../ui.js";

export const memories = () => getKV("memory", []);

export async function addMemory(text) {
  text = (text || "").trim();
  if (!text) return false;
  const list = memories();
  if (list.some((m) => m.text.toLowerCase() === text.toLowerCase())) return false;
  list.push({ id: uid(), text, created: Date.now() });
  await setKV("memory", list);
  toast("Đã ghi nhớ: " + text.slice(0, 60));
  return true;
}

export function memoryPrompt() {
  if (!settings.memoryOn) return "";
  const list = memories();
  if (!list.length) return "";
  return "Những điều bạn đã ghi nhớ về người dùng (dùng khi liên quan, đừng nhắc lại nguyên văn):\n" + list.map((m) => "- " + m.text).join("\n");
}

export function openMemory() {
  const box = el("div", { class: "stack" });
  const toggle = el("label", { class: "check" }, el("input", { type: "checkbox", checked: settings.memoryOn, onchange: (e) => { settings.memoryOn = e.target.checked; saveSettings(); } }), " Dùng bộ nhớ trong các cuộc trò chuyện");
  const input = el("input", { class: "field", placeholder: "Ví dụ: Tôi là lập trình viên Python, sống ở Hà Nội" });
  const list = el("div", { class: "stack" });
  const render = () => {
    list.innerHTML = "";
    const items = memories();
    if (!items.length) list.append(el("p", { class: "muted", text: "Chưa có gì. Bạn có thể thêm ở trên, hoặc bấm “Ghi nhớ” trên một tin nhắn. Model hỗ trợ công cụ cũng có thể tự đề xuất ghi nhớ." }));
    for (const m of items.slice().reverse()) {
      list.append(el("div", { class: "list-row" }, el("div", { class: "grow", text: m.text }),
        el("button", { class: "icon-btn", html: ICON.trash, title: "Xoá", onclick: async () => { await setKV("memory", memories().filter((x) => x.id !== m.id)); render(); } })));
    }
  };
  const form = el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); if (await addMemory(input.value)) { input.value = ""; render(); } } },
    input, el("button", { class: "btn", type: "submit", text: "Thêm" }));
  box.append(toggle, form, list);
  render();
  openSheet("Bộ nhớ", box);
}
