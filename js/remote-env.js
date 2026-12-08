// Remote access client mode: this page was opened from the FPT Chat app on a computer
// (http://<computer>:8765/?t=<token>), which serves the app, holds the data and the API key,
// and runs file/MCP tools. The computer marks the page with <meta name="fptchat-remote">.
export const REMOTE = !!document.querySelector('meta[name="fptchat-remote"]');

const KEY = "fptchat.remoteToken";
if (REMOTE) {
  const t = new URLSearchParams(location.search).get("t");
  if (t) {
    localStorage.setItem(KEY, t);
    history.replaceState(null, "", location.pathname + location.hash); // keep the token out of history
  }
}
/** Settings of the computer the phone should follow (Base URL, current model). */
export const remoteInfo = { baseUrl: "", model: "", host: "" };

export const remoteToken = () => localStorage.getItem(KEY) || "";

/** fetch() to the computer's /__remote__ API with the pairing token. */
export function rfetch(path, opts = {}) {
  return fetch(path, { ...opts, headers: { ...(opts.headers || {}), "X-Remote-Token": remoteToken() } });
}

export async function rjson(path, body) {
  const res = await rfetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (res.status === 401) throw new Error("Mã kết nối không đúng hoặc đã đổi. Quét lại mã QR trên máy tính.");
  if (!res.ok) throw new Error((() => { try { return JSON.parse(text).error; } catch { return text; } })() || "HTTP " + res.status);
  return text ? JSON.parse(text) : null;
}
