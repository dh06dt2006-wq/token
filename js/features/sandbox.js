// Runs JavaScript written by the model, isolated from the app:
//  sandboxed iframe (opaque origin: no access to our storage, API key or conversations)
//  + CSP with no network access + a Web Worker inside it, terminated after a timeout,
// so even an endless loop cannot freeze the app.

const RUNNER = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:">
<script>
const WORKER = ${JSON.stringify(`
  const out = [];
  const fmt = (v) => typeof v === "string" ? v : (() => { try { return JSON.stringify(v, null, 2); } catch { return String(v); } })();
  for (const k of ["log", "info", "warn", "error", "table"]) console[k] = (...a) => { out.push(a.map(fmt).join(" ")); };
  onmessage = async (e) => {
    const { code, files, input } = e.data;
    try {
      const fn = new (Object.getPrototypeOf(async function () {}).constructor)("files", "input", code);
      const result = await fn(files, input);
      postMessage({ ok: true, logs: out, result: result === undefined ? undefined : JSON.parse(JSON.stringify(result ?? null)) });
    } catch (err) {
      postMessage({ ok: false, logs: out, error: String(err && err.stack || err) });
    }
  };
`)};
onmessage = (e) => {
  const { id, code, files, input, timeout } = e.data;
  const w = new Worker(URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })));
  const done = (r) => { clearTimeout(t); w.terminate(); parent.postMessage({ id, ...r }, "*"); };
  const t = setTimeout(() => done({ ok: false, logs: [], error: "Quá thời gian chạy (" + timeout / 1000 + " giây)" }), timeout);
  w.onmessage = (m) => done(m.data);
  w.onerror = (err) => { err.preventDefault(); done({ ok: false, logs: [], error: err.message }); };
  w.postMessage({ code, files, input });
};
parent.postMessage({ ready: true }, "*");
<\/script>`;

let frame, ready;
const waiting = new Map();

function ensureFrame() {
  if (ready) return ready;
  ready = new Promise((resolve) => {
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.display = "none";
    frame.srcdoc = RUNNER;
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
