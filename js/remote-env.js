// Remote access client mode: this page was opened from the FPT Chat app on a computer
// (http://<computer>:8765/?t=<token>), which serves the app, holds the data and the API key,
// and runs file/MCP tools. The computer marks the page with <meta name="fptchat-remote">.
export const REMOTE = !!document.querySelector('meta[name="fptchat-remote"]');

const KEY = "fptchat.remoteToken";

function deviceName() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Thiết bị";
  const br = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return br ? `${os} · ${br}` : os;
}

/**
 * First visit from the QR code (?p=<pairing code>): ask the computer for a device token. The
 * person at the computer has to allow it, so this can take a moment.
 */
async function pairIfAsked() {
  const code = new URLSearchParams(location.search).get("p");
  if (!code) return;
  history.replaceState(null, "", location.pathname + location.hash); // keep the code out of history
  const note = document.createElement("div");
  note.className = "remote-pairing";
  note.textContent = "Đang chờ máy tính cho phép thiết bị này… Bấm “Cho phép” trên máy tính.";
  document.body?.append(note);
  try {
    const res = await fetch("/__remote__/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, name: deviceName() }) });
    const j = await res.json().catch(() => ({}));
    if (res.ok && j.token) localStorage.setItem(KEY, j.token);
    else alert(j.error || "Không ghép đôi được (HTTP " + res.status + ")");
  } catch (e) {
    alert("Không kết nối được máy tính: " + e.message);
  } finally {
    note.remove();
  }
}
if (REMOTE) await pairIfAsked();
/** Settings of the computer the phone should follow (Base URL, current model). */
export const remoteInfo = { baseUrl: "", model: "", host: "" };

export const remoteToken = () => localStorage.getItem(KEY) || "";
export const forgetRemoteToken = () => localStorage.removeItem(KEY);

/** fetch() to the computer's /__remote__ API with the pairing token. */
export function rfetch(path, opts = {}) {
  return fetch(path, { ...opts, headers: { ...(opts.headers || {}), "X-Remote-Token": remoteToken() } });
}

export async function rjson(path, body) {
  const res = await rfetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (res.status === 401) throw new Error("Thiết bị này chưa được ghép đôi hoặc đã bị thu hồi. Quét lại mã QR trên máy tính.");
  if (!res.ok) throw new Error((() => { try { return JSON.parse(text).error; } catch { return text; } })() || "HTTP " + res.status);
  return text ? JSON.parse(text) : null;
}
