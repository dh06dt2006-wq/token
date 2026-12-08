// Prompt library + "/" slash-command menu in the composer.
import { getKV, setKV } from "../store.js";
import { settings } from "../state.js";
import { el, uid, openSheet, promptText, ICON, $, escapeAttr } from "../ui.js";

const DEFAULT_PROMPTS = [
  { id: "p1", name: "dich", desc: "Dịch sang tiếng Anh tự nhiên", text: "Dịch đoạn sau sang tiếng Anh tự nhiên, giữ nguyên ý và giọng văn:\n\n{{text}}" },
  { id: "p2", name: "tomtat", desc: "Tóm tắt ý chính", text: "Tóm tắt nội dung sau thành 5 ý chính, mỗi ý một câu:\n\n{{text}}" },
  { id: "p3", name: "sualoi", desc: "Sửa chính tả & ngữ pháp", text: "Sửa lỗi chính tả, ngữ pháp và diễn đạt cho đoạn văn sau. Trả về bản đã sửa, sau đó liệt kê ngắn gọn các chỗ đã sửa:\n\n{{text}}" },
  { id: "p4", name: "giaithich", desc: "Giải thích đơn giản", text: "Giải thích khái niệm sau thật dễ hiểu, kèm ví dụ đời thường:\n\n{{text}}" },
  { id: "p5", name: "email", desc: "Viết email công việc", text: "Viết một email công việc lịch sự, ngắn gọn với nội dung:\n\n{{text}}" },
  { id: "p6", name: "review", desc: "Review code", text: "Review đoạn code sau: tìm bug, vấn đề bảo mật, hiệu năng và đề xuất cải thiện cụ thể.\n\n```\n{{text}}\n```" },
];

/** Built-in commands that do something instead of inserting text. */
export const COMMANDS = [
  { name: "anh", desc: "Tạo ảnh từ mô tả (cần chọn model ảnh trong Cài đặt)", needs: () => !!settings.imageModel },
  { name: "nho", desc: "Ghi nhớ một điều về bạn" },
  { name: "lich", desc: "Lên lịch một tác vụ tự động" },
];

export const prompts = () => getKV("prompts", DEFAULT_PROMPTS);

let menu, items = [], active = 0;

/** Wire the slash menu to the composer textarea. onCommand(name, rest) handles built-in commands. */
export function initSlashMenu(input, onCommand) {
  menu = $("#slashMenu");
  input.addEventListener("input", () => update(input));
  input.addEventListener("keydown", (e) => {
    if (menu.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      paint();
    } else if ((e.key === "Enter" || e.key === "Tab") && items.length) {
      e.preventDefault();
      e.stopImmediatePropagation();
      choose(input, items[active], onCommand);
    } else if (e.key === "Escape") hide();
  }, true);
  input.addEventListener("blur", () => setTimeout(hide, 150));
  menu.addEventListener("mousedown", (e) => e.preventDefault());
  menu.addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (b) choose(input, items[+b.dataset.i], onCommand);
  });
}

function update(input) {
  const m = input.value.match(/^\/(\S*)$/);
  if (!m) return hide();
  const q = m[1].toLowerCase();
  items = [
    ...COMMANDS.filter((c) => !c.needs || c.needs()).map((c) => ({ ...c, cmd: true })),
    ...prompts(),
  ].filter((p) => p.name.toLowerCase().includes(q) || (p.desc || "").toLowerCase().includes(q));
  items.push({ manage: true, name: "Quản lý prompt…" });
  active = 0;
  paint();
  menu.hidden = false;
}

function paint() {
  menu.innerHTML = items.map((p, i) => p.manage
    ? `<button data-i="${i}" class="slash-item manage${i === active ? " on" : ""}">${ICON.edit}<span>${p.name}</span></button>`
    : `<button data-i="${i}" class="slash-item${i === active ? " on" : ""}"><b>/${escapeAttr(p.name)}</b><span>${escapeAttr(p.desc || p.text.slice(0, 60))}</span>${p.cmd ? '<em>lệnh</em>' : ""}</button>`).join("");
  menu.querySelector(".on")?.scrollIntoView({ block: "nearest" });
}

const hide = () => menu && (menu.hidden = true);

function choose(input, p, onCommand) {
  hide();
  if (p.manage) { input.value = ""; return managePrompts(); }
  if (p.cmd) {
    input.value = `/${p.name} `;
    input.focus();
    onCommand?.("hint", p);
    return;
  }
  const at = p.text.indexOf("{{text}}");
  input.value = p.text.replace("{{text}}", "");
  input.focus();
  const pos = at >= 0 ? at : input.value.length;
  input.setSelectionRange(pos, pos);
  input.dispatchEvent(new Event("input"));
}

export function managePrompts() {
  const box = el("div", { class: "stack" });
  const render = () => {
    box.innerHTML = "";
    box.append(el("p", { class: "muted small", text: "Gõ / trong ô nhắn tin để dùng. {{text}} là chỗ con trỏ được đặt vào." }));
    for (const p of prompts()) {
      box.append(el("div", { class: "list-row" },
        el("div", { class: "grow" }, el("b", { text: "/" + p.name }), " ", el("span", { class: "muted", text: p.desc || "" }), el("div", { class: "muted small clamp", text: p.text })),
        el("button", { class: "icon-btn", html: ICON.edit, title: "Sửa", onclick: () => edit(p) }),
        el("button", { class: "icon-btn", html: ICON.trash, title: "Xoá", onclick: async () => { await setKV("prompts", prompts().filter((x) => x.id !== p.id)); render(); } })));
    }
    box.append(el("button", { class: "btn full", text: "+ Thêm prompt", onclick: () => edit() }));
  };
  const edit = async (p) => {
    const name = await promptText("Lệnh (không dấu, không khoảng trắng)", p?.name || "");
    if (!name) return;
    const desc = await promptText("Mô tả ngắn", p?.desc || "");
    if (desc == null) return;
    const text = await promptText("Nội dung prompt", p?.text || "{{text}}", { multiline: true });
    if (!text) return;
    const list = prompts().filter((x) => x.id !== p?.id);
    list.push({ id: p?.id || uid(), name: name.replace(/\s+/g, "-").replace(/^\//, ""), desc, text });
    await setKV("prompts", list);
    render();
  };
  render();
  openSheet("Thư viện prompt", box);
}
