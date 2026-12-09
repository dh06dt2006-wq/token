// Projects (like Claude Projects / ChatGPT GPTs): group chats with shared instructions,
// a default model and knowledge files that are put into the context.
import { state } from "../state.js";
import { data, put, remove, findProject } from "../store.js";
import { el, uid, openSheet, toast, ICON, fmtNum, estimateTokens } from "../ui.js";
import { readTextFile, fileChip } from "./files.js";
import { isAllowed } from "./policy.js";

const KNOWLEDGE_TOKEN_WARN = 60_000;

export function projectPrompt(projectId) {
  const p = findProject(projectId);
  if (!p) return "";
  let s = `Bạn đang làm việc trong dự án “${p.name}”.`;
  if (p.instructions?.trim()) s += "\n\nHướng dẫn của dự án:\n" + p.instructions.trim();
  if (p.files?.length) {
    s += "\n\nTài liệu kiến thức của dự án (dùng làm nguồn tham khảo chính khi trả lời):\n";
    s += p.files.map((f) => `<document name="${f.name}">\n${f.text}\n</document>`).join("\n\n");
  }
  return s;
}

/** Create (no arg) or edit a project. onDone(project|null) after save/delete. */
export function openProjectEditor(project, onDone) {
  const p = project ? structuredClone(project) : { id: uid(), name: "", instructions: "", model: "", files: [], created: Date.now() };
  const name = el("input", { class: "field", placeholder: "Ví dụ: Luận văn, Công việc, Học tiếng Anh", value: p.name });
  const instr = el("textarea", { class: "field", rows: 5, placeholder: "AI nên làm gì / trả lời thế nào trong dự án này?" });
  instr.value = p.instructions;
  const model = el("input", { class: "field", list: "modelDatalist", placeholder: "(dùng model đang chọn)", value: p.model || "" });
  const files = el("div", { class: "chips" });
  const tokens = el("p", { class: "muted small" });
  const renderFiles = () => {
    files.innerHTML = "";
    p.files.forEach((f, i) => files.append(fileChip(f, () => { p.files.splice(i, 1); renderFiles(); })));
    const t = p.files.reduce((n, f) => n + estimateTokens(f.text), 0);
    tokens.textContent = p.files.length ? `Tổng ~${fmtNum(t)} tokens được gửi kèm mỗi tin nhắn.` + (t > KNOWLEDGE_TOKEN_WARN ? " ⚠️ Khá lớn: có thể vượt giới hạn ngữ cảnh của model và tốn token." : "") : "";
  };
  const picker = el("input", { type: "file", multiple: true, hidden: true, onchange: async (e) => {
    for (const f of e.target.files) {
      try { p.files.push({ name: f.name, size: f.size, text: await readTextFile(f) }); } catch (err) { toast(err.message, 4000); }
    }
    e.target.value = "";
    renderFiles();
  } });
  renderFiles();

  const form = el("form", { class: "stack", method: "dialog" },
    el("label", {}, "Tên dự án", name),
    el("label", {}, "Hướng dẫn", instr),
    el("label", {}, "Model mặc định", model),
    el("div", {}, el("b", { text: "Tệp kiến thức" }), el("p", { class: "muted small", text: "PDF, văn bản, code, CSV… Nội dung được gửi kèm mọi cuộc trò chuyện trong dự án." }), files, tokens,
      el("button", { class: "btn", type: "button", html: ICON.plus + " Thêm tệp", onclick: () => picker.click() }), picker),
    el("div", { class: "row" },
      project && el("button", { class: "btn danger", type: "button", text: "Xoá dự án", onclick: async () => {
        if (!confirm(`Xoá dự án “${p.name}”? Các cuộc trò chuyện vẫn được giữ lại.`)) return;
        for (const c of data.convs.filter((c) => c.projectId === p.id)) { c.projectId = null; put("convs", c); }
        await remove("projects", p.id);
        if (state.projectId === p.id) state.projectId = null;
        d.close();
        onDone?.(null);
      } }),
      el("button", { class: "btn primary", type: "submit", text: project ? "Lưu" : "Tạo dự án" })));
  form.addEventListener("submit", (e) => {
    p.name = name.value.trim();
    if (!p.name) { e.preventDefault(); name.focus(); return; }
    p.instructions = instr.value;
    p.model = model.value.trim();
    if (p.model && !isAllowed(p.model)) { e.preventDefault(); toast("Model này không nằm trong danh sách được phép"); model.focus(); return; }
    put("projects", p);
    onDone?.(p);
  });
  const d = openSheet(project ? "Sửa dự án" : "Dự án mới", form);
  if (!project) setTimeout(() => name.focus(), 50);
}
