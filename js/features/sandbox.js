// Runs JavaScript written by the model, isolated from the app (see /sandbox.html):
//  sandboxed iframe (opaque origin: no access to our storage, API key or conversations)
//  + its own CSP with no network access + a Web Worker inside it, terminated after a timeout,
// so even an endless loop cannot freeze the app. It is a separate file, not srcdoc, so the
// app's own (stricter) CSP does not apply to it and its CSP does not depend on the app's.

let frame, ready;
const waiting = new Map();

function ensureFrame() {
  if (ready) return ready;
  ready = new Promise((resolve) => {
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.display = "none";
    frame.src = new URL("../../sandbox.html", import.meta.url).href;
    window.addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow) return;
      if (e.data?.ready) return resolve();
      const cb = waiting.get(e.data?.id);
      if (cb) { waiting.delete(e.data.id); cb(e.data); }
    });
    document.body.append(frame);
  });
  return ready;
}

let seq = 0;
/** → { ok, logs: string[], result?, error? } */
export async function runJs(code, { files = {}, input = null, timeout = 15000 } = {}) {
  await ensureFrame();
  const id = ++seq;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    frame.contentWindow.postMessage({ id, code: String(code), files, input, timeout }, "*");
  });
}
