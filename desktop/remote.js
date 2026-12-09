// Remote access: lets a phone (or another computer) on the same network use this app.
// The phone scans a QR code, http://<this computer>:<port>/?p=<pairing code>, and gets the app with
// this computer's conversations, projects, tasks, workspaces (file tools run here) and API key
// (the key never leaves this computer: API calls are proxied and the key is added here).
//
// Security:
//  • Pairing: the code in the QR works once and for 10 minutes, and the person at the computer must
//    click "Cho phép" for each new device. The device then gets its own token (only a hash is kept
//    here), which can be revoked one by one.
//  • Every /__remote__ call needs a device token; repeated wrong tokens/codes from one address lock
//    it out for 15 minutes. Requests from other web sites (Origin) are refused.
//  • Secrets stay here: the API key and MCP tokens are added by this computer when it forwards a
//    request, they are never sent to the phone. Local (stdio) MCP servers run only if approved here.
//  • Plain HTTP on the local network: use it only on trusted Wi-Fi (or over Tailscale/VPN).
//
//   GET  /…                    the web app (index.html marked as remote client)
//   GET  /__remote__/db        snapshot of the data           (token required for /__remote__/*)
//   POST /__remote__/db        {op: put|remove|kv, …} change from the phone
//   GET  /__remote__/events    server-sent events: changes made elsewhere
//   POST /__remote__/proxy?u=  API / web request through this computer
//   POST /__remote__/fs        workspace file operation
//   POST /__remote__/mcp       message to a local (stdio) MCP server
//   GET  /__remote__/info      computer name
//   POST /__remote__/pair      {code, name} → {token} once the computer's user allows it
"use strict";
const { authorize: authorizeSource } = require("./sources");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { net } = require("electron");

const MIME = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", webmanifest: "application/json", svg: "image/svg+xml",
  png: "image/png", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", wasm: "application/wasm", map: "application/json",
};

let server = null;
let opts = null; // see start()
let mirror = { convs: [], projects: [], tasks: [], kv: {} };
const clients = new Set(); // SSE responses
let pairing = null; // { code, expires }
const failures = new Map(); // ip → { count, until }

const PAIR_TTL = 10 * 60_000;
const MAX_FAILS = 10;
const LOCK_MS = 15 * 60_000;
/** What the phone sees instead of an MCP token; the proxy swaps the real one back in. */
const HIDDEN = "__fptchat_host_secret__";

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest();

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

function pairCode(fresh = false) {
  if (fresh || !pairing || pairing.expires < Date.now()) pairing = { code: crypto.randomBytes(15).toString("base64url"), expires: Date.now() + PAIR_TTL };
  return pairing;
}

function status({ fresh = false } = {}) {
  if (!server) return { running: false };
  const port = server.address().port;
  const p = pairCode(fresh);
  return {
    running: true, port, host: os.hostname(), clients: clients.size, pairExpires: p.expires, pairPath: `/?p=${p.code}`,
    devices: opts.devices().map(({ id, name, created, lastSeen, ip }) => ({ id, name, created, lastSeen, ip })),
    urls: lanAddresses().map((a) => ({ name: a.name, url: `http://${a.address}:${port}/?p=${p.code}` })),
  };
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), geolocation=(), payment=(), usb=()",
};

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json" : "text/plain; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...headers });
  res.end(data);
}

const readBody = (req, limit = 60 * 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("Body too large")); req.destroy(); } else chunks.push(c); });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});

const ipOf = (req) => String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");

function locked(ip) {
  const f = failures.get(ip);
  return !!f && f.until > Date.now();
}
function fail(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count++;
  if (f.count >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.count = 0; }
  failures.set(ip, f);
}

/** The device whose token this request carries (constant-time compare of hashes), or null. */
function deviceOf(req, url) {
  const got = String(req.headers["x-remote-token"] || url.searchParams.get("t") || "");
  if (!got) return null;
  const h = sha256(got);
  let found = null;
  for (const d of opts.devices()) {
    const want = Buffer.from(d.hash, "hex");
    if (want.length === h.length && crypto.timingSafeEqual(want, h)) found = d;
  }
  return found;
}

/** Browsers send Origin on cross-site requests: only this server's own pages may call the API. */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

/** Copy of a change/snapshot with MCP tokens replaced, for the phone. */
function hideSecrets(kv) {
  if (!kv || !Array.isArray(kv.mcpServers)) return kv;
  return { ...kv, mcpServers: kv.mcpServers.map((s) => (s && s.token ? { ...s, token: HIDDEN } : s)) };
}
const forPhone = (c) => (c.op === "kv" && c.key === "mcpServers" ? { ...c, val: hideSecrets({ mcpServers: c.val }).mcpServers } : c);
/** A phone saved the server list: put back the tokens it never saw. */
function restoreSecrets(c) {
  if (c.op !== "kv" || c.key !== "mcpServers" || !Array.isArray(c.val)) return c;
  const old = new Map((mirror.kv.mcpServers || []).map((s) => [s.id, s]));
  return { ...c, val: c.val.map((s) => (s && s.token === HIDDEN ? { ...s, token: old.get(s.id)?.token || "" } : s)) };
}

function applyToMirror(c) {
  if (c.op === "put") {
    const list = mirror[c.store];
    if (!list) return;
    const i = list.findIndex((x) => x.id === c.obj.id);
    if (i >= 0) list[i] = c.obj; else list.push(c.obj);
  } else if (c.op === "remove") {
    if (mirror[c.store]) mirror[c.store] = mirror[c.store].filter((x) => x.id !== c.id);
  } else if (c.op === "kv") {
    mirror.kv[c.key] = c.val;
  }
}

/** Tell connected phones about a change (from this computer or another phone). */
function broadcast(c, except) {
  const line = `data: ${JSON.stringify(forPhone(c))}\n\n`;
  for (const res of clients) if (res !== except) res.write(line);
}

async function serveStatic(res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, "Bad request"); }
  if (rel === "/" || rel === "") rel = "/index.html";
  const root = opts.webRoot;
  const file = path.resolve(root, "." + rel);
  if (file !== root && !file.startsWith(root + path.sep)) return send(res, 404, "Not found");
  try {
    let data = await fs.promises.readFile(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    if (rel === "/index.html") {
      data = Buffer.from(data.toString("utf8").replace("<head>", '<head>\n  <meta name="fptchat-remote" content="1">'));
    }
    const headers = { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-cache" };
    if (rel === "/index.html") headers["Content-Security-Policy"] = "connect-src 'self'; frame-ancestors 'none'";
    if (rel === "/artifact.html" || rel === "/sandbox.html") headers["X-Frame-Options"] = "SAMEORIGIN";
    send(res, 200, data, headers);
  } catch {
    send(res, 404, "Not found");
  }
}

function allowedTarget(target) {
  let u;
  try { u = new URL(target); } catch { return null; }
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return u;
  return null;
}

async function proxy(req, res, url) {
  const target = allowedTarget(url.searchParams.get("u") || "");
  if (!target) return send(res, 400, "Only https:// URLs are allowed");
  const headers = {};
  for (const k of ["authorization", "content-type", "accept", "mcp-session-id", "mcp-protocol-version", "x-api-key", "anthropic-version", "anthropic-beta", "x-github-api-version"]) if (req.headers[k]) headers[k] = req.headers[k];
  // The phone has no API keys: add this computer's key for calls to one of its AI sources.
  const base = String(opts.getBaseUrl() || "").replace(/\/+$/, "");
  const source = opts.sourceForUrl ? opts.sourceForUrl(target.href) : null;
  if (source) authorizeSource(headers, source);
  else {
    const key = opts.getKey();
    if (key && base && target.href.startsWith(base + "/") && !/^Bearer\s+\S+/.test(headers.authorization || "")) headers.authorization = "Bearer " + key;
  }
  // …and the MCP token, only for that MCP server's own address.
  if ((headers.authorization || "").includes(HIDDEN)) {
    const s = (mirror.kv.mcpServers || []).find((x) => x && x.url && x.token && target.href.startsWith(x.url));
    if (s) headers.authorization = /^(bearer|basic|token) /i.test(s.token) ? s.token : "Bearer " + s.token;
    else delete headers.authorization;
  }
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);
  // The computer's model list applies to phones too: a phone cannot ask for another model.
  const allowed = opts.allowedModels ? opts.allowedModels() : [];
  if (allowed.length && !source?.internal && (source || (base && target.href.startsWith(base + "/"))) && body && body.length) {
    let model;
    try { model = JSON.parse(body.toString("utf8")).model; } catch {}
    // Extra sources are listed by key ("p_x:model"), the request carries the bare model id.
    if (model !== undefined && source && source.id !== "main") model = source.id + ":" + model;
    if (model !== undefined && !allowed.includes(model)) return send(res, 403, { error: { message: `Model “${model}” không nằm trong danh sách được phép trên máy tính.` } });
  }
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  try {
    const r = await net.fetch(target.href, { method: req.method, headers, body: body && body.length ? body : undefined, signal: ac.signal });
    const out = { ...SECURITY_HEADERS, "Cache-Control": "no-store" };
    for (const [k, v] of r.headers) if (!["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(k)) out[k] = v;
    out["X-Content-Type-Options"] = "nosniff";
    // Never let a proxied response act as a page of this origin.
    out["Content-Security-Policy"] = "sandbox; default-src 'none'";
    res.writeHead(r.status, out);
    if (!r.body) return res.end();
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value)); // streamed: replies appear word by word on the phone
    }
    res.end();
  } catch (e) {
    if (!res.headersSent) send(res, 502, "Không kết nối được: " + (e && e.message));
    else res.end();
  }
}

async function pair(req, res, ip) {
  let msg;
  try { msg = JSON.parse((await readBody(req, 4096)).toString("utf8")); } catch { return send(res, 400, { error: "bad request" }); }
  const code = String(msg.code || "");
  const p = pairing;
  const ok = p && p.expires > Date.now() && code.length === p.code.length && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(p.code));
  if (!ok) { fail(ip); return send(res, 401, { error: "Mã QR không đúng hoặc đã hết hạn. Tạo mã mới trên máy tính rồi quét lại." }); }
  pairing = null; // one use only
  const name = String(msg.name || "Thiết bị").replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 60) || "Thiết bị";
  if (!(await opts.approveDevice({ name, ip }))) return send(res, 403, { error: "Máy tính đã từ chối thiết bị này." });
  const token = crypto.randomBytes(32).toString("base64url");
  const device = { id: crypto.randomUUID(), name, ip, hash: sha256(token).toString("hex"), created: Date.now(), lastSeen: Date.now() };
  opts.saveDevices([...opts.devices(), device]);
  return send(res, 200, { token, name });
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const ip = ipOf(req);
  if (!url.pathname.startsWith("/__remote__/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
    return serveStatic(res, url);
  }
  if (locked(ip)) return send(res, 429, { error: "Sai mã quá nhiều lần, thử lại sau 15 phút." });
  if (!sameOrigin(req)) return send(res, 403, { error: "forbidden" });
  const route = url.pathname.slice("/__remote__/".length);
  if (route === "pair" && req.method === "POST") return pair(req, res, ip);
  const device = deviceOf(req, url);
  if (!device) { fail(ip); return send(res, 401, { error: "Mã kết nối không đúng" }); }
  if (Date.now() - (device.lastSeen || 0) > 60_000) {
    opts.saveDevices(opts.devices().map((d) => (d.id === device.id ? { ...d, lastSeen: Date.now(), ip } : d)));
  }
  try {
    if (route === "info") return send(res, 200, { host: os.hostname(), baseUrl: opts.getBaseUrl(), device: device.name });
    if (route === "db" && req.method === "GET") {
      const hint = { ...(mirror.hint || {}), allowedModels: opts.allowedModels ? opts.allowedModels() : [] };
      if (opts.providers) hint.providers = opts.providers(); // live: sources added after mirroring started
      return send(res, 200, { ...mirror, hint, kv: hideSecrets(mirror.kv) });
    }
    if (route === "db" && req.method === "POST") {
      let c = JSON.parse((await readBody(req)).toString("utf8"));
      if (!["put", "remove", "kv"].includes(c.op)) return send(res, 400, { error: "bad op" });
      if (c.op !== "kv" && !["convs", "projects", "tasks"].includes(c.store)) return send(res, 400, { error: "bad store" });
      if (c.op === "put" && (!c.obj || typeof c.obj.id !== "string")) return send(res, 400, { error: "bad object" });
      if (c.op === "kv" && (typeof c.key !== "string" || ["__proto__", "constructor", "prototype"].includes(c.key))) return send(res, 400, { error: "bad key" });
      c = restoreSecrets(c);
      applyToMirror(c);
      broadcast(c);
      opts.onChange(c); // into this computer's own database
      return send(res, 200, { ok: true });
    }
    if (route === "events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", ...SECURITY_HEADERS });
      res.write(": hello\n\n");
      res.deviceId = device.id;
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (route === "proxy") return proxy(req, res, url);
    if (route === "fs") {
      const msg = JSON.parse((await readBody(req)).toString("utf8"));
      if (!opts.allowedRoots().includes(msg.ref)) return send(res, 403, { error: "Workspace không có trên máy tính này" });
      return send(res, 200, await opts.fsRun(msg.ref, msg.op, msg));
    }
    if (route === "mcp") {
      const msg = JSON.parse((await readBody(req)).toString("utf8"));
      // A phone can never start a program here: only servers already approved on this computer.
      if (!msg.server || !opts.mcpAllowed(msg.server)) return send(res, 403, { error: "Máy chủ MCP này chưa được cho phép trên máy tính. Mở Luna trên máy tính và dùng nó một lần để duyệt." });
      return send(res, 200, await opts.mcpSend(msg.server, msg.message) ?? null);
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 500, { error: String(e && e.message || e) });
  }
}

/**
 * o = { webRoot, port, bind?, getKey, getBaseUrl, allowedRoots, fsRun, mcpSend, mcpAllowed(server),
 *       onChange(change), devices(), saveDevices(list), approveDevice({name, ip}) → Promise<bool> }
 */
function start(o) {
  stop();
  opts = o;
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => { handle(req, res).catch(() => { try { send(res, 500, "error"); } catch {} }); });
    server.headersTimeout = 20_000;
    server.on("error", (e) => { server = null; reject(e.code === "EADDRINUSE" ? new Error(`Cổng ${o.port} đang được dùng, hãy chọn cổng khác`) : e); });
    server.listen(o.port, o.bind || "0.0.0.0", () => resolve(status()));
  });
}

function stop() {
  for (const res of clients) res.end();
  clients.clear();
  if (server) server.close();
  server = null;
  pairing = null;
}

/** Revoke one device (or all): its token stops working and its live connection is closed. */
function revoke(id) {
  opts.saveDevices(id ? opts.devices().filter((d) => d.id !== id) : []);
  for (const res of clients) if (!id || res.deviceId === id) { res.end(); clients.delete(res); }
}

/** The computer's own page sends its data once, then every change. */
function setSnapshot(s) { mirror = { convs: s.convs || [], projects: s.projects || [], tasks: s.tasks || [], kv: s.kv || {}, hint: s.hint || {} }; }
function localChange(c) { applyToMirror(c); broadcast(c); }

module.exports = { start, stop, status, revoke, setSnapshot, localChange, HIDDEN };
