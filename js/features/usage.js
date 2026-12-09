// Usage statistics, costs and monthly limits.
// Every model call is logged (tokens in/out per day and model, in kv "usage") — titles and scheduled
// tasks included, and it survives deleting conversations. Prices (VNĐ per 1M tokens) are set by the
// user in kv "pricing". A monthly limit can warn at 80% and block at 100% (checked in api.complete).
import { settings, saveSettings } from "../state.js";
import { getKV, setKV, data } from "../store.js";
import { el, openSheet, toast, download, estimateTokens } from "../ui.js";
import { PolicyError, requireAdmin } from "./policy.js";

const fmtNum = (n) => Math.round(Number(n) || 0).toLocaleString("vi-VN");

const dayKey = (t = Date.now()) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const monthKey = (t = Date.now()) => dayKey(t).slice(0, 7);

/** { "2026-12-09": { "model-a": { in, out, n } } } */
const ledger = () => getKV("usage", {}) || {};

export function recordUsage(model, usage, { messages, content } = {}) {
  if (!model) return;
  const inTok = usage?.prompt_tokens ?? estimateTokens(JSON.stringify(messages || []));
  const outTok = usage?.completion_tokens ?? estimateTokens(content || "");
  const all = { ...ledger() };
  const day = (all[dayKey()] = { ...(all[dayKey()] || {}) });
  const m = (day[model] = { ...(day[model] || { in: 0, out: 0, n: 0 }) });
  m.in += inTok || 0;
  m.out += outTok || 0;
  m.n += 1;
  // Keep about 400 days.
  const keys = Object.keys(all).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete all[k];
  setKV("usage", all);
  warnIfNear();
}

export const pricing = () => getKV("pricing", {}) || {};

/** Cost in VNĐ of tokens for a model, by the price table (0 if no price set). */
export function costOf(model, inTok, outTok) {
  const p = pricing()[model];
  if (!p) return 0;
  return (inTok * (Number(p.in) || 0) + outTok * (Number(p.out) || 0)) / 1e6;
}

/** Totals for days whose key starts with `prefix` ("2026-12" for a month). */
export function totals(prefix = monthKey()) {
  const out = { in: 0, out: 0, n: 0, cost: 0, models: {} };
  for (const [day, models] of Object.entries(ledger())) {
    if (!day.startsWith(prefix)) continue;
    for (const [model, u] of Object.entries(models)) {
      const c = costOf(model, u.in, u.out);
      out.in += u.in; out.out += u.out; out.n += u.n; out.cost += c;
      const t = (out.models[model] ||= { in: 0, out: 0, n: 0, cost: 0 });
      t.in += u.in; t.out += u.out; t.n += u.n; t.cost += c;
    }
  }
  return out;
}

/** {used, limit, ratio, kind} of this month, or null with no limit. */
export function quotaStatus() {
  const q = settings.quota;
  if (!q || !(Number(q.limit) > 0)) return null;
  const t = totals();
  const used = q.kind === "vnd" ? t.cost : t.in + t.out;
  return { used, limit: Number(q.limit), ratio: used / Number(q.limit), kind: q.kind, block: !!q.block };
}

const fmtQuota = (v, kind) => (kind === "vnd" ? fmtNum(Math.round(v)) + " đ" : fmtNum(Math.round(v)) + " token");

export function checkQuota() {
  const s = quotaStatus();
  if (s && s.block && s.ratio >= 1) {
    throw new PolicyError(`Đã dùng hết hạn mức tháng này (${fmtQuota(s.used, s.kind)} / ${fmtQuota(s.limit, s.kind)}). Liên hệ quản trị viên hoặc nâng hạn mức trong Cài đặt → Thống kê sử dụng.`);
  }
}

function warnIfNear() {
  const s = quotaStatus();
  if (!s || s.ratio < 0.8) return;
  const key = "fptchat.quotaWarned";
  const tag = monthKey() + (s.ratio >= 1 ? ":100" : ":80");
  if (localStorage.getItem(key) === tag) return;
  localStorage.setItem(key, tag);
  toast(s.ratio >= 1 ? `⚠️ Đã dùng hết hạn mức tháng (${fmtQuota(s.used, s.kind)}).` : `⚠️ Đã dùng ${Math.round(s.ratio * 100)}% hạn mức tháng.`, 6000);
}

// ---------- UI ----------

function dailySeries(days = 30) {
  const all = ledger();
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const t = Date.now() - i * 86400000;
    const k = dayKey(t);
    let tok = 0, cost = 0, n = 0;
    for (const [model, u] of Object.entries(all[k] || {})) { tok += u.in + u.out; cost += costOf(model, u.in, u.out); n += u.n; }
    out.push({ day: k, label: `${new Date(t).getDate()}/${new Date(t).getMonth() + 1}`, tok, cost, n });
  }
  return out;
}

/** Single-series column chart (tokens per day), with a hover tooltip. Plain HTML, no library. */
function chart(series) {
  const max = Math.max(1, ...series.map((d) => d.tok));
  const peak = series.reduce((a, b) => (b.tok > a.tok ? b : a), series[0]);
  const tip = el("div", { class: "uc-tip", hidden: true });
  const cols = el("div", { class: "uc-cols", role: "img", "aria-label": "Token mỗi ngày trong 30 ngày qua" });
  for (const d of series) {
    const h = d.tok ? Math.max(2, Math.round((d.tok / max) * 100)) : 0;
    const col = el("div", { class: "uc-col", tabindex: 0 },
      d === peak && d.tok ? el("span", { class: "uc-peak", text: fmtNum(d.tok) }) : null,
      el("span", { class: "uc-bar", style: { height: h + "%" } }));
    const show = () => {
      tip.hidden = false;
      tip.textContent = `${d.label}: ${fmtNum(d.tok)} token · ${d.n} lượt` + (d.cost ? ` · ${fmtNum(Math.round(d.cost))} đ` : "");
      const r = col.getBoundingClientRect(), p = cols.getBoundingClientRect();
      tip.style.left = Math.min(Math.max(0, r.left - p.left + r.width / 2 - 80), p.width - 160) + "px";
    };
    col.addEventListener("pointerenter", show);
    col.addEventListener("focus", show);
    col.addEventListener("pointerleave", () => (tip.hidden = true));
    col.addEventListener("blur", () => (tip.hidden = true));
    cols.append(col);
  }
  return el("div", { class: "uc" },
    el("div", { class: "uc-plot" }, tip, cols),
    el("div", { class: "uc-axis" }, el("span", { text: series[0].label }), el("span", { text: "Hôm nay" })));
}

export async function openUsage() {
  const box = el("div", { class: "stack usage" });
  const render = () => {
    box.innerHTML = "";
    const month = totals();
    const q = quotaStatus();
    box.append(el("div", { class: "uc-hero" },
      el("div", {}, el("small", { class: "muted", text: "Tháng này" }), el("b", { text: fmtNum(month.in + month.out) + " token" })),
      el("div", {}, el("small", { class: "muted", text: "Chi phí ước tính" }), el("b", { text: month.cost ? fmtNum(Math.round(month.cost)) + " đ" : "—" })),
      el("div", {}, el("small", { class: "muted", text: "Số lượt gọi" }), el("b", { text: fmtNum(month.n) }))));
    if (q) {
      const pct = Math.min(100, Math.round(q.ratio * 100));
      box.append(el("div", { class: "quota" + (q.ratio >= 1 ? " over" : q.ratio >= 0.8 ? " near" : "") },
        el("div", { class: "quota-bar" }, el("span", { style: { width: pct + "%" } })),
        el("small", { text: `${q.ratio >= 1 ? "⛔" : q.ratio >= 0.8 ? "⚠️" : "✓"} Hạn mức: ${fmtQuota(q.used, q.kind)} / ${fmtQuota(q.limit, q.kind)} (${pct}%)${q.block ? " · chặn khi hết" : ""}` })));
    }
    box.append(el("h3", { text: "30 ngày qua (token mỗi ngày)" }), chart(dailySeries()));

    // Per-model table (also the accessible view of the data).
    const rows = Object.entries(month.models).sort((a, b) => b[1].in + b[1].out - (a[1].in + a[1].out));
    const table = el("table", { class: "usage-table" },
      el("thead", {}, el("tr", {}, ...["Model", "Lượt", "Token vào", "Token ra", "Chi phí (đ)", "Giá vào / ra (đ / 1M token)"].map((h) => el("th", { text: h })))),
      el("tbody", {}, ...(rows.length ? rows : [["(chưa có)", { in: 0, out: 0, n: 0, cost: 0 }]]).map(([model, t]) => {
        const p = pricing()[model] || {};
        const pin = el("input", { class: "field num", type: "number", min: 0, step: "any", value: p.in ?? "", placeholder: "0", "aria-label": "Giá token vào" });
        const pout = el("input", { class: "field num", type: "number", min: 0, step: "any", value: p.out ?? "", placeholder: "0", "aria-label": "Giá token ra" });
        const save = async () => { await setKV("pricing", { ...pricing(), [model]: { in: Number(pin.value) || 0, out: Number(pout.value) || 0 } }); render(); };
        pin.onchange = pout.onchange = save;
        return el("tr", {}, el("td", { text: model }), el("td", { text: fmtNum(t.n) }), el("td", { text: fmtNum(t.in) }), el("td", { text: fmtNum(t.out) }),
          el("td", { text: t.cost ? fmtNum(Math.round(t.cost)) : "—" }), el("td", {}, model === "(chưa có)" ? "" : el("div", { class: "row" }, pin, pout)));
      })));
    box.append(el("h3", { text: "Theo model (tháng này)" }), el("div", { class: "table-wrap" }, table),
      el("small", { class: "muted", text: "Nhập giá theo bảng giá của nhà cung cấp để app tính chi phí. Token được lấy từ phản hồi của API (ước lượng nếu API không trả về)." }));

    // Limit.
    const kind = el("select", { class: "field" },
      el("option", { value: "tokens", text: "Token / tháng", selected: settings.quota?.kind !== "vnd" }),
      el("option", { value: "vnd", text: "VNĐ / tháng (theo bảng giá)", selected: settings.quota?.kind === "vnd" }));
    const limit = el("input", { class: "field", type: "number", min: 0, step: "any", placeholder: "Không giới hạn", value: settings.quota?.limit || "" });
    const block = el("label", { class: "check" }, el("input", { type: "checkbox", checked: !!settings.quota?.block }), " Chặn gửi tin khi hết hạn mức (không chỉ cảnh báo)");
    box.append(el("h3", { text: "Hạn mức hằng tháng" }),
      el("div", { class: "row wrap" }, kind, limit),
      block,
      el("div", { class: "row wrap" },
        el("button", { class: "btn primary", type: "button", text: "Lưu hạn mức", onclick: async () => {
          if (!(await requireAdmin())) return;
          settings.quota = Number(limit.value) > 0 ? { kind: kind.value, limit: Number(limit.value), block: block.querySelector("input").checked } : null;
          saveSettings();
          localStorage.removeItem("fptchat.quotaWarned");
          toast(settings.quota ? "Đã đặt hạn mức" : "Đã bỏ hạn mức");
          render();
        } }),
        el("button", { class: "btn ghost", type: "button", text: "Xuất CSV", onclick: exportCsv }),
        el("button", { class: "btn ghost", type: "button", text: "Xoá thống kê", onclick: async () => {
          if (!(await requireAdmin()) || !confirm("Xoá toàn bộ số liệu thống kê?")) return;
          await setKV("usage", {});
          render();
        } })));
    box.append(el("small", { class: "muted", text: `Dữ liệu từ ${data.convs.length} cuộc trò chuyện và mọi lượt gọi model trên thiết bị này (kể cả đặt tiêu đề, tác vụ).` }));
  };
  render();
  openSheet("Thống kê sử dụng", box, { wide: true });
}

export function csv() {
  const lines = [["ngay", "model", "luot", "token_vao", "token_ra", "chi_phi_vnd"].join(",")];
  for (const [day, models] of Object.entries(ledger()).sort()) {
    for (const [model, u] of Object.entries(models)) {
      lines.push([day, `"${model.replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`, u.n, u.in, u.out, Math.round(costOf(model, u.in, u.out))].join(","));
    }
  }
  return lines.join("\n");
}

function exportCsv() {
  download(`fpt-chat-thong-ke-${dayKey()}.csv`, "﻿" + csv(), "text/csv");
}
