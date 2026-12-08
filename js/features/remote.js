// Remote access between devices.
//  • On the Windows app (host): start/stop the LAN server, show the QR code, mirror every
//    change of the local database to connected phones and apply theirs.
//  • On a phone/tablet/other computer (client, REMOTE): live updates from the computer.
import { state, settings } from "../state.js";
import { data, applyChange, onStoreChange, snapshot, findConv } from "../store.js";
import { NATIVE, PLATFORM, native, onNative } from "../native.js";
import { REMOTE, remoteToken, rjson } from "../remote-env.js";
import { el, toast, openSheet } from "../ui.js";

export const canHost = () => NATIVE && PLATFORM === "windows";

/** After a change from another device: refresh what is on screen. */
async function refresh(c) {
  if (c.store === "convs" || c.op === "remove") {
    if (state.current && c.obj?.id === state.current.id && !state.controller) {
      state.current = findConv(c.obj.id);
      (await import("../chat.js")).renderMessages();
    }
    document.dispatchEvent(new Event("convs-change"));
  }
  if (c.store === "tasks") document.dispatchEvent(new Event("tasks-change"));
  if (c.op === "kv") document.dispatchEvent(new Event("convs-change"));
}

// ---------------- host (Windows app) ----------------

let mirroring = false;
function startMirroring() {
  if (mirroring) return;
  mirroring = true;
  native("remoteSnapshot", { data: { ...snapshot(), hint: { baseUrl: settings.baseUrl, model: settings.model } } }).catch(() => {});
  onStoreChange((c) => {
    if (c.op === "kv" && c.key === "workspaces") c = { ...c, val: (c.val || []).filter((w) => w.kind !== "handle") };
    native("remoteChange", { change: c }).catch(() => {});
  });
}

function stopMirroring() {
  mirroring = false;
  onStoreChange(null);
}

// ---------------- client (phone) ----------------

function listen() {
  let opened = false;
  const es = new EventSource("/__remote__/events?t=" + encodeURIComponent(remoteToken()));
  es.onopen = async () => {
    if (opened) {
      // Reconnected: changes may have been missed while offline, reload everything.
      Object.assign(data, await rjson("/__remote__/db"));
      document.dispatchEvent(new Event("convs-change"));
      document.dispatchEvent(new Event("tasks-change"));
    }
    opened = true;
    document.body.classList.remove("remote-offline");
  };
  es.onerror = () => document.body.classList.add("remote-offline");
  es.onmessage = async (e) => {
    const c = JSON.parse(e.data);
    await applyChange(c);
    refresh(c);
  };
}

export async function remoteFs(ws, op, args) {
  return rjson("/__remote__/fs", { ...args, ref: ws.ref, op });
}

export function initRemote() {
  if (REMOTE) {
    listen();
    rjson("/__remote__/info").then((i) => { state.remoteHost = i.host; }).catch(() => {});
    return;
  }
  if (!canHost()) return;
  onNative("remoteDb", async (c) => {
    await applyChange(c);
    refresh(c);
    if (c.store === "tasks") (await import("./scheduler.js")).syncNative();
  });
  native("remoteStatus").then((s) => s?.running && startMirroring()).catch(() => {});
}

// ---------------- UI ----------------

async function qrSvg(text) {
  const { default: qrcode } = await import("../../vendor/qrcode/qrcode.mjs");
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
}

/** Settings → Truy cập từ xa (Windows app). */
export function openRemoteHost() {
  const box = el("div", { class: "stack remote-host" });
  const render = async () => {
    const s = await native("remoteStatus");
    box.innerHTML = "";
    const port = el("input", { class: "field", type: "number", min: 1024, max: 65535, value: s.port || s.savedPort || 8765, style: "width:7em" });
    box.append(el("p", { class: "muted small", text: "Cho điện thoại (hoặc máy khác) trong cùng mạng Wi-Fi dùng FPT Chat của máy này: chung lịch sử, dự án, tác vụ, workspace (đọc/ghi file trên máy này), máy chủ MCP và API key — key không rời khỏi máy tính." }));
    if (!s.running) {
      box.append(el("div", { class: "row" }, el("span", { text: "Cổng" }), port,
        el("button", { class: "btn primary", type: "button", text: "Bật truy cập từ xa", onclick: async () => {
          try { await native("remoteEnable", { on: true, port: Number(port.value) || 8765 }); startMirroring(); render(); }
          catch (e) { toast(e.message, 5000); }
        } })));
    } else {
      box.append(el("p", { text: `✅ Đang bật trên cổng ${s.port} · ${s.clients} thiết bị đang kết nối` }));
      if (!s.urls.length) box.append(el("p", { class: "err", text: "Máy chưa kết nối mạng LAN/Wi-Fi nào." }));
      for (const u of s.urls) {
        const qr = el("div", { class: "qr", html: await qrSvg(u.url) });
        box.append(el("div", { class: "card stack" },
          el("b", { text: "Quét bằng camera điện thoại" + (s.urls.length > 1 ? ` (${u.name})` : "") }), qr,
          el("code", { class: "small", text: u.url.replace(/t=.*/, "t=…") }),
          el("button", { class: "btn ghost", type: "button", text: "Sao chép đường dẫn", onclick: () => native("copy", { text: u.url }).then(() => toast("Đã sao chép")) })));
      }
      box.append(
        el("p", { class: "muted small", text: "Điện thoại phải dùng cùng Wi-Fi. Đi ra ngoài: cài Tailscale (miễn phí) trên cả hai máy rồi dùng địa chỉ 100.x.x.x của máy tính thay cho IP Wi-Fi. Kết nối trong mạng nội bộ không mã hoá: chỉ bật trên mạng tin cậy. Ai có đường dẫn (kèm mã) đều dùng được — đổi mã để thu hồi." }),
        el("div", { class: "row wrap" },
          el("button", { class: "btn ghost", type: "button", text: "Đổi mã kết nối", onclick: async () => { await native("remoteNewToken"); toast("Đã đổi mã — các thiết bị cũ cần quét lại"); render(); } }),
          el("button", { class: "btn danger", type: "button", text: "Tắt", onclick: async () => { await native("remoteEnable", { on: false }); stopMirroring(); render(); } })));
    }
  };
  render();
  openSheet("Truy cập từ xa", box, { wide: true });
}

/** How to use the computer's folders/app from this device. */
export function openRemoteConnect() {
  openSheet("Dùng máy tính từ điện thoại", el("div", { class: "stack" },
    el("p", { text: "Điện thoại không mở được thư mục trên máy tính trực tiếp. Hãy dùng Truy cập từ xa:" }),
    el("ol", {},
      el("li", { text: "Trên máy tính, mở app FPT Chat cho Windows → Cài đặt → Truy cập từ xa → Bật." }),
      el("li", { text: "Quét mã QR hiện ra bằng camera điện thoại (cùng Wi-Fi)." }),
      el("li", { text: "Trang mở ra chính là FPT Chat của máy tính: chọn workspace của máy tính để AI đọc/sửa file ở đó." })),
    el("p", { class: "muted small", text: "Mẹo: trong Safari bấm Chia sẻ → Thêm vào MH chính để mở nhanh lần sau." })));
}

export { REMOTE };
