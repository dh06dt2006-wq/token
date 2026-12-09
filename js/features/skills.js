// Skills: packs of instructions + tools you switch on per conversation (like Claude Skills).
// Built in: Lập trình, Kế toán, Xử lý file & dữ liệu. You can add your own (instructions only).
import { settings, saveSettings, state } from "../state.js";
import { getKV, setKV, put } from "../store.js";
import { $, el, uid, openSheet } from "../ui.js";
import { runJs } from "./sandbox.js";
import { pathOf } from "../tree.js";

// ---------------- accounting helpers ----------------

const DIGITS = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];

function readTriple(n, full) {
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), u = n % 10;
  const out = [];
  if (h > 0 || full) out.push(DIGITS[h], "trăm");
  if (t === 0) { if (u > 0 && (h > 0 || full)) out.push("lẻ"); }
  else if (t === 1) out.push("mười");
  else out.push(DIGITS[t], "mươi");
  if (u > 0) {
    if (u === 1 && t > 1) out.push("mốt");
    else if (u === 5 && t > 0) out.push("lăm");
    else out.push(DIGITS[u]);
  }
  return out.join(" ");
}

/** 1500000 → "Một triệu năm trăm nghìn đồng" (as written on Vietnamese invoices). */
export function moneyInWords(amount, currency = "đồng") {
  let n = Math.round(Math.abs(Number(amount)));
  if (!Number.isFinite(n)) throw new Error("Số tiền không hợp lệ");
  if (n === 0) return "Không " + currency;
  const groups = [];
  while (n > 0) { groups.push(n % 1000); n = Math.floor(n / 1000); }
  const words = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (!groups[i]) continue;
    const unit = ["", "nghìn", "triệu"][i % 3] + " tỷ".repeat(Math.floor(i / 3));
    words.push(readTriple(groups[i], i < groups.length - 1), unit.trim());
  }
  const s = (Number(amount) < 0 ? "âm " : "") + words.filter(Boolean).join(" ").replace(/\s+/g, " ") + " " + currency;
  return s[0].toUpperCase() + s.slice(1);
}

const round = (x) => Math.round(x);

function vatCalc({ amount, rate = 10, mode = "add" }) {
  const r = Number(rate) / 100;
  const a = Number(amount);
  if (mode === "extract") {
    const before = a / (1 + r);
    return { gia_chua_thue: round(before), tien_thue: round(a - before), tong_thanh_toan: round(a), thue_suat: rate + "%" };
  }
  return { gia_chua_thue: round(a), tien_thue: round(a * r), tong_thanh_toan: round(a * (1 + r)), thue_suat: rate + "%" };
}

function depreciation({ cost, years, method = "straight_line", salvage = 0, start_year }) {
  const C = Number(cost), N = Number(years), S = Number(salvage) || 0;
  if (!(C > 0 && N > 0)) throw new Error("Cần nguyên giá và số năm > 0");
  const rows = [];
  let book = C;
  const y0 = Number(start_year) || new Date().getFullYear();
  if (method === "declining_balance") {
    // Thông tư 45/2013/TT-BTC: hệ số 1,5 (≤4 năm), 2,0 (4–6 năm), 2,5 (>6 năm); switch to straight line when that is higher.
    const k = N <= 4 ? 1.5 : N <= 6 ? 2 : 2.5;
    const rate = (1 / N) * k;
    for (let i = 0; i < N; i++) {
      const left = N - i;
      const db = book * rate, sl = (book - S) / left;
      const dep = i === N - 1 ? book - S : Math.max(db, sl);
      book -= dep;
      rows.push({ nam: y0 + i, khau_hao: round(dep), luy_ke: round(C - book), gia_tri_con_lai: round(book) });
    }
    return { phuong_phap: `Số dư giảm dần có điều chỉnh (hệ số ${k})`, ty_le_nam: (rate * 100).toFixed(2) + "%", bang: rows };
  }
  const dep = (C - S) / N;
  for (let i = 0; i < N; i++) {
    book -= dep;
    rows.push({ nam: y0 + i, khau_hao: round(dep), khau_hao_thang: round(dep / 12), luy_ke: round(C - book), gia_tri_con_lai: round(book) });
  }
  return { phuong_phap: "Đường thẳng", ty_le_nam: ((1 / N) * 100).toFixed(2) + "%", bang: rows };
}

function loanSchedule({ principal, annual_rate, months, method = "annuity" }) {
  const P = Number(principal), n = Math.round(Number(months)), i = Number(annual_rate) / 100 / 12;
  if (!(P > 0 && n > 0)) throw new Error("Cần số tiền vay và số tháng > 0");
  if (n > 600) throw new Error("Tối đa 600 tháng");
  const rows = [];
  let bal = P, totalInt = 0;
  const pay = method === "annuity" ? (i ? (P * i) / (1 - Math.pow(1 + i, -n)) : P / n) : 0;
  for (let k = 1; k <= n; k++) {
    const interest = bal * i;
    const princ = method === "annuity" ? pay - interest : P / n;
    bal -= princ;
    totalInt += interest;
    rows.push({ ky: k, goc: round(princ), lai: round(interest), tong_tra: round(princ + interest), du_no: round(Math.max(0, bal)) });
  }
  const show = rows.length > 36 ? [...rows.slice(0, 12), { ky: "…" }, ...rows.slice(-6)] : rows;
  return {
    phuong_phap: method === "annuity" ? "Trả góp đều hằng tháng (gốc + lãi cố định)" : "Gốc đều, lãi theo dư nợ giảm dần",
    tong_lai: round(totalInt), tong_phai_tra: round(P + totalInt), bang: show,
    ghi_chu: rows.length > 36 ? "Bảng rút gọn; dùng create_file để xuất đủ " + rows.length + " kỳ ra Excel." : undefined,
  };
}

/** Monthly Vietnamese personal income tax on salary (progressive). */
function pitCalc({ gross, dependents = 0, insurance, personal_deduction = 15_500_000, dependent_deduction = 6_200_000, brackets }) {
  const G = Number(gross);
  // Employee insurance 10.5 % (BHXH 8 + BHYT 1.5 + BHTN 1) of the salary unless given.
  const ins = insurance != null ? Number(insurance) : round(G * 0.105);
  const taxable = Math.max(0, G - ins - Number(personal_deduction) - Number(dependents) * Number(dependent_deduction));
  const B = brackets || [[5e6, 5], [10e6, 10], [18e6, 15], [32e6, 20], [52e6, 25], [80e6, 30], [Infinity, 35]];
  let tax = 0, prev = 0;
  const detail = [];
  for (const [upTo, rate] of B) {
    const part = Math.min(taxable, upTo) - prev;
    if (part <= 0) break;
    tax += (part * rate) / 100;
    detail.push({ bac: rate + "%", thu_nhap_tinh_thue: round(part), thue: round((part * rate) / 100) });
    prev = upTo;
  }
  return {
    thu_nhap: round(G), bao_hiem: ins, giam_tru_ban_than: Number(personal_deduction), giam_tru_phu_thuoc: Number(dependents) * Number(dependent_deduction),
    thu_nhap_tinh_thue: round(taxable), thue_tncn: round(tax), thuc_nhan: round(G - ins - tax), chi_tiet: detail,
    ghi_chu: "Mặc định: giảm trừ 15,5 triệu/6,2 triệu (NQ 110/2025, từ kỳ tính thuế 2026) và biểu lũy tiến 7 bậc; bảo hiểm 10,5% chưa áp mức trần. Truyền brackets/insurance nếu quy định khác.",
  };
}

// ---------------- file output ----------------

const MIME = { csv: "text/csv", md: "text/markdown", txt: "text/plain", json: "application/json", html: "text/html", xml: "application/xml", js: "text/javascript", py: "text/x-python", sql: "text/plain", svg: "image/svg+xml", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

const blobToDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });

async function createFile({ filename, content, sheets, save_to_workspace, path }, ctx) {
  const name = String(filename || "file.txt").replace(/[\\/:*?"<>|]/g, "_");
  const ext = name.split(".").pop().toLowerCase();
  let blob;
  if (ext === "xlsx") {
    const { writeXlsx } = await import("./sheets.js");
    let data = sheets;
    if (!data && content) data = [{ name: "Sheet1", rows: String(content).trim().split("\n").map((l) => l.split(",")) }];
    if (!Array.isArray(data) || !data.length) throw new Error("Với .xlsx cần sheets: [{name, rows: [[…]]}]");
    blob = writeXlsx(data);
  } else {
    // UTF-8 BOM so Excel opens Vietnamese CSV correctly.
    blob = new Blob([ext === "csv" ? "﻿" : "", String(content ?? "")], { type: (MIME[ext] || "text/plain") + ";charset=utf-8" });
  }
  if (blob.size > 8_000_000) throw new Error("File quá lớn (>8 MB)");
  const out = { name, size: blob.size, mime: MIME[ext] || "application/octet-stream", dataUrl: await blobToDataUrl(blob) };
  if (save_to_workspace && ctx.workspace) {
    const { writeWorkspaceFile } = await import("./workspace.js");
    const target = path || name;
    out.savedTo = (await writeWorkspaceFile(ctx.workspace, target, blob, ctx.conv)) ? `${ctx.workspace.name}/${target}` : undefined;
  }
  ctx.outFiles.push(out);
  return { created: true, filename: name, bytes: blob.size, saved_to_workspace: out.savedTo || false, note: "File đã hiện cho người dùng tải về. Đừng chèn nội dung file hay link vào câu trả lời." };
}

// ---------------- code runner ----------------

async function runJavascript({ code, workspace_files }, ctx) {
  const files = {};
  for (const n of ctx.conv ? pathOf(ctx.conv) : []) for (const f of n.files || []) files[f.name] = f.text;
  if (workspace_files?.length) {
    if (!ctx.workspace) throw new Error("Cuộc trò chuyện chưa gắn workspace");
    const { readText } = await import("./workspace.js");
    for (const p of workspace_files.slice(0, 20)) files[p] = await readText(ctx.workspace, p, ctx.conv);
  }
  const r = await runJs(code, { files });
  return { ok: r.ok, console: r.logs.join("\n").slice(0, 20000), result: r.result, error: r.error };
}

// ---------------- tools ----------------

export const SKILL_TOOLS = {
  run_javascript: {
    label: "Chạy code",
    schema: {
      description: "Chạy đoạn JavaScript (thân hàm async) trong sandbox không có mạng, tối đa 15 giây, để tính toán, xử lý dữ liệu, kiểm thử thuật toán. Biến `files` là object {tên file: nội dung văn bản} của các file người dùng đính kèm (và workspace_files nếu có). Dùng console.log để in và `return` để trả kết quả (JSON).",
      parameters: { type: "object", properties: {
        code: { type: "string", description: "Ví dụ: const rows = files['data.csv'].split('\\n'); return rows.length;" },
        workspace_files: { type: "array", items: { type: "string" }, description: "Đường dẫn file trong workspace cần nạp vào `files` (tối đa 20)" },
      }, required: ["code"] },
    },
    run: runJavascript,
  },
  create_file: {
    label: "Tạo file",
    schema: {
      description: "Tạo file để người dùng tải về: .xlsx (truyền sheets), .csv, .md, .txt, .json, .html, code… Có thể lưu thẳng vào workspace.",
      parameters: { type: "object", properties: {
        filename: { type: "string", description: "Tên file kèm đuôi, ví dụ bao-cao-thang-12.xlsx" },
        content: { type: "string", description: "Nội dung cho file văn bản (CSV, Markdown, code…)" },
        sheets: { type: "array", description: "Cho .xlsx: [{name, rows: [[ô, …], …]}]; dòng đầu là tiêu đề; số để dạng number; chuỗi bắt đầu bằng = là công thức", items: { type: "object", properties: { name: { type: "string" }, rows: { type: "array", items: { type: "array", items: {} } } } } },
        save_to_workspace: { type: "boolean", description: "Lưu thêm vào workspace của cuộc trò chuyện" },
        path: { type: "string", description: "Đường dẫn trong workspace khi lưu (mặc định = filename)" },
      }, required: ["filename"] },
    },
    run: createFile,
  },
  vat_calc: {
    label: "Tính thuế GTGT",
    schema: {
      description: "Tính thuế GTGT (VAT): thêm thuế vào giá chưa thuế (mode=add) hoặc tách thuế từ tổng thanh toán (mode=extract).",
      parameters: { type: "object", properties: { amount: { type: "number" }, rate: { type: "number", description: "Thuế suất %: 0, 5, 8, 10" }, mode: { type: "string", enum: ["add", "extract"] } }, required: ["amount"] },
    },
    run: vatCalc,
  },
  depreciation_schedule: {
    label: "Khấu hao TSCĐ",
    schema: {
      description: "Lập bảng khấu hao tài sản cố định theo năm: đường thẳng hoặc số dư giảm dần có điều chỉnh (TT 45/2013/TT-BTC).",
      parameters: { type: "object", properties: { cost: { type: "number", description: "Nguyên giá" }, years: { type: "number", description: "Thời gian sử dụng (năm)" }, method: { type: "string", enum: ["straight_line", "declining_balance"] }, salvage: { type: "number" }, start_year: { type: "integer" } }, required: ["cost", "years"] },
    },
    run: depreciation,
  },
  loan_schedule: {
    label: "Lịch trả nợ vay",
    schema: {
      description: "Lập lịch trả nợ vay theo tháng: trả góp đều (annuity) hoặc gốc đều lãi giảm dần (equal_principal).",
      parameters: { type: "object", properties: { principal: { type: "number" }, annual_rate: { type: "number", description: "Lãi suất %/năm" }, months: { type: "integer" }, method: { type: "string", enum: ["annuity", "equal_principal"] } }, required: ["principal", "annual_rate", "months"] },
    },
    run: loanSchedule,
  },
  pit_calc: {
    label: "Thuế TNCN",
    schema: {
      description: "Tính thuế thu nhập cá nhân hằng tháng từ tiền lương, tiền công (biểu lũy tiến từng phần) và lương thực nhận.",
      parameters: { type: "object", properties: {
        gross: { type: "number", description: "Tổng thu nhập chịu thuế trong tháng" }, dependents: { type: "integer" },
        insurance: { type: "number", description: "Tiền bảo hiểm bắt buộc người lao động đóng (mặc định 10,5% lương)" },
        personal_deduction: { type: "number" }, dependent_deduction: { type: "number" },
        brackets: { type: "array", description: "Biểu thuế tuỳ chỉnh: [[mức trên của bậc, thuế suất %], …], bậc cuối dùng 1e15", items: { type: "array", items: { type: "number" } } },
      }, required: ["gross"] },
    },
    run: pitCalc,
  },
  money_in_words: {
    label: "Đọc số tiền",
    schema: {
      description: "Đọc số tiền bằng chữ tiếng Việt như trên hoá đơn, chứng từ (ví dụ 1.500.000 → Một triệu năm trăm nghìn đồng).",
      parameters: { type: "object", properties: { amount: { type: "number" }, currency: { type: "string", description: "Mặc định: đồng" } }, required: ["amount"] },
    },
    run: ({ amount, currency }) => ({ amount, words: moneyInWords(amount, currency || "đồng") }),
  },
};

// ---------------- skills ----------------

export const BUILTIN_SKILLS = [
  {
    id: "code", name: "Lập trình", icon: "💻",
    description: "Viết, đọc, sửa, review code; chạy thử JavaScript; làm việc với workspace.",
    tools: ["run_javascript", "create_file"],
    instructions: `Bạn là kỹ sư phần mềm cấp cao.
- Trước khi sửa code trong workspace: tìm (ws_search) và đọc (ws_read_file) đúng các file liên quan; tôn trọng phong cách, thư viện và cấu trúc sẵn có.
- Sửa nhỏ, có mục tiêu bằng ws_edit_file; giải thích ngắn gọn thay đổi và lý do; nêu cách chạy/kiểm thử.
- Dùng run_javascript để kiểm chứng thuật toán, biểu thức chính quy, xử lý dữ liệu thay vì đoán kết quả.
- Code trả lời luôn đặt trong khối \`\`\` có tên ngôn ngữ; không bịa API — nếu không chắc, nói rõ.
- Khi review: ưu tiên lỗi đúng/sai, bảo mật, hiệu năng, rồi mới tới phong cách.`,
  },
  {
    id: "accounting", name: "Kế toán", icon: "📊",
    description: "Kế toán & thuế Việt Nam: định khoản, VAT, TNCN, khấu hao, vay, đọc số tiền, lập bảng Excel.",
    tools: ["vat_calc", "pit_calc", "depreciation_schedule", "loan_schedule", "money_in_words", "run_javascript", "create_file"],
    instructions: `Bạn là kế toán trưởng am hiểu chế độ kế toán Việt Nam (Thông tư 200/2014/TT-BTC, Thông tư 133/2016/TT-BTC cho DN nhỏ và vừa), thuế GTGT, TNDN, TNCN và hoá đơn điện tử.
- Định khoản ghi rõ Nợ/Có, số hiệu tài khoản và tên tài khoản, số tiền; trình bày dạng bảng.
- Mọi phép tính tiền dùng công cụ (vat_calc, pit_calc, depreciation_schedule, loan_schedule, run_javascript) — không tính nhẩm. Định dạng số theo kiểu Việt Nam: 1.500.000 đ.
- Đọc số tiền bằng chữ bằng money_in_words khi lập chứng từ.
- Khi người dùng cần sổ sách, bảng lương, bảng khấu hao, báo cáo: xuất file .xlsx bằng create_file (có dòng tiêu đề, công thức SUM khi phù hợp).
- Nêu căn cứ pháp lý khi có thể; quy định thuế thay đổi thường xuyên nên nhắc người dùng đối chiếu văn bản mới nhất khi số liệu phụ thuộc vào mức giảm trừ, thuế suất, ngưỡng.`,
  },
  {
    id: "files", name: "Xử lý file & dữ liệu", icon: "🗂️",
    description: "Đọc, làm sạch, gộp, phân tích CSV/Excel/Word/PDF; chuyển đổi định dạng; xuất file kết quả.",
    tools: ["run_javascript", "create_file"],
    instructions: `Bạn là chuyên gia xử lý dữ liệu và tài liệu.
- File đính kèm có sẵn trong biến \`files\` của run_javascript (tên file → nội dung văn bản; Excel được chuyển thành CSV theo sheet). File trong workspace nạp qua workspace_files.
- Với dữ liệu bảng: dùng run_javascript để đếm, lọc, gộp, thống kê, kiểm tra trùng lặp/thiếu — không ước lượng bằng mắt. Báo số liệu chính xác.
- Kết quả dạng bảng/file: xuất bằng create_file (.xlsx cho người dùng văn phòng, .csv/.json khi cần nhập vào hệ thống khác) và tóm tắt những gì đã làm.
- Giữ nguyên dữ liệu gốc; nêu rõ giả định khi làm sạch dữ liệu.`,
  },
];

export const customSkills = () => getKV("skills", []);
export const allSkills = () => [...BUILTIN_SKILLS, ...customSkills()];

/** Skills switched on for the conversation (or for the next new chat). */
export function activeSkills(conv = state.current) {
  const ids = conv ? conv.skills || [] : settings.skills || [];
  return allSkills().filter((s) => ids.includes(s.id));
}

export function skillToolEnabled(name, conv) {
  return activeSkills(conv).some((s) => s.tools?.includes(name));
}

export function skillsPrompt(conv) {
  const list = activeSkills(conv);
  if (!list.length) return "";
  return list.map((s) => `## Kỹ năng: ${s.name}\n${s.instructions}`).join("\n\n");
}

async function setSkills(ids) {
  settings.skills = ids;
  saveSettings();
  if (state.current) { state.current.skills = ids; await put("convs", state.current); }
  updateSkillChip();
}

export function updateSkillChip() {
  const btn = $("#skillBtn");
  if (!btn) return;
  const list = activeSkills();
  btn.classList.toggle("active", list.length > 0);
  btn.title = list.length ? "Kỹ năng: " + list.map((s) => s.name).join(", ") : "Kỹ năng (lập trình, kế toán, xử lý file…)";
  btn.querySelector("span").textContent = list.length === 1 ? list[0].icon + " " + list[0].name : list.length ? list.map((s) => s.icon).join("") : "";
}

export function openSkillMenu() {
  const on = new Set(activeSkills().map((s) => s.id));
  const box = el("div", { class: "stack" });
  for (const s of allSkills()) {
    box.append(el("label", { class: "check skill-row" },
      el("input", { type: "checkbox", checked: on.has(s.id), onchange: (e) => { e.target.checked ? on.add(s.id) : on.delete(s.id); setSkills([...on]); } }),
      el("span", {}, el("b", { text: `${s.icon} ${s.name}` }), el("small", { class: "muted", text: " — " + (s.description || "") }))));
  }
  box.append(el("p", { class: "muted small", text: settings.toolsOn ? "Kỹ năng thêm hướng dẫn chuyên môn và công cụ cho AI trong cuộc trò chuyện này." : "⚠️ Đang tắt công cụ trong Cài đặt: kỹ năng chỉ thêm hướng dẫn, không có công cụ." }),
    el("div", { class: "row wrap" },
      el("button", { class: "btn ghost", type: "button", text: "Quản lý kỹ năng…", onclick: () => { d.close(); manageSkills(); } }),
      el("button", { class: "btn ghost", type: "button", text: "Máy chủ MCP…", onclick: async () => { d.close(); (await import("./mcp.js")).manageMcp(); } })));
  const d = openSheet(state.current ? "Kỹ năng cho cuộc trò chuyện này" : "Kỹ năng cho cuộc trò chuyện mới", box);
}

export function manageSkills() {
  const box = el("div", { class: "stack" });
  const render = () => {
    box.innerHTML = "";
    box.append(el("p", { class: "muted small", text: "Kỹ năng có sẵn: " + BUILTIN_SKILLS.map((s) => s.icon + " " + s.name).join(", ") + ". Tạo kỹ năng riêng bằng cách viết hướng dẫn chuyên môn (quy trình công ty, mẫu báo cáo, quy tắc code…)." }));
    for (const s of customSkills()) {
      const name = el("input", { class: "field", value: s.name, placeholder: "Tên kỹ năng" });
      const icon = el("input", { class: "field", value: s.icon || "⭐", maxlength: 4, style: "width:4.5em" });
      const desc = el("input", { class: "field", value: s.description || "", placeholder: "Mô tả ngắn" });
      const ins = el("textarea", { class: "field", rows: 5, placeholder: "Hướng dẫn cho AI khi bật kỹ năng này…" });
      ins.value = s.instructions || "";
      const tools = el("label", { class: "check" }, el("input", { type: "checkbox", checked: !!s.tools?.length }), " Cho dùng công cụ chạy code & tạo file");
      const save = () => setKV("skills", customSkills().map((x) => (x.id === s.id ? { ...x, name: name.value.trim() || "Kỹ năng", icon: icon.value.trim() || "⭐", description: desc.value, instructions: ins.value, tools: tools.querySelector("input").checked ? ["run_javascript", "create_file"] : [] } : x)));
      for (const i of [name, icon, desc, ins, tools]) i.addEventListener("change", () => { save(); updateSkillChip(); });
      box.append(el("div", { class: "card stack" }, el("div", { class: "row" }, icon, name), desc, ins, tools,
        el("div", { class: "row end" }, el("button", { class: "btn danger", type: "button", text: "Xoá", onclick: async () => {
          if (!confirm(`Xoá kỹ năng “${s.name}”?`)) return;
          await setKV("skills", customSkills().filter((x) => x.id !== s.id));
          render(); updateSkillChip();
        } }))));
    }
    box.append(el("button", { class: "btn ghost", type: "button", text: "+ Kỹ năng mới", onclick: async () => {
      await setKV("skills", [...customSkills(), { id: "sk_" + uid(), name: "Kỹ năng mới", icon: "⭐", description: "", instructions: "", tools: [] }]);
      render();
    } }));
  };
  render();
  openSheet("Kỹ năng", box, { wide: true });
}

export function initSkills() {
  $("#skillBtn")?.addEventListener("click", openSkillMenu);
  document.addEventListener("convs-change", updateSkillChip);
  updateSkillChip();
}

