// Remote access: lets a phone (or another computer) on the same network use this app.
// The phone opens http://<this computer>:<port>/?t=<token> in its browser and gets the app with
// this computer's conversations, projects, tasks, workspaces (file tools run here) and API key
// (the key never leaves this computer: API calls are proxied and the key is added here).
//
//   GET  /…                    the web app (index.html marked as remote client)
//   GET  /__remote__/db        snapshot of the data           (token required for /__remote__/*)
//   POST /__remote__/db        {op: put|remove|kv, …} change from the phone
//   GET  /__remote__/events    server-sent events: changes made elsewhere
//   POST /__remote__/proxy?u=  API / web request through this computer
//   POST /__remote__/fs        workspace file operation
//   POST /__remote__/mcp       message to a local (stdio) MCP server
//   GET  /__remote__/info      computer name
"use strict";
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
let opts = null; // { webRoot, port, token, getKey, fsRun, mcpSend, allowedRoots, onChange }
let mirror = { convs: [], projects: [], tasks: [], kv: {} };
const clients = new Set(); // SSE responses

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

function status() {
  if (!server) return { running: false };
  const port = server.address().port;
  return {
    running: true, port, token: opts.token, host: os.hostname(), clients: clients.size,
    urls: lanAddresses().map((a) => ({ name: a.name, url: `http://${a.address}:${port}/?t=${opts.token}` })),
  };
}

function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json" : "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(data);
}

const readBody = (req, limit = 60 * 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("Body too large")); req.destroy(); } else chunks.push(c); });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});

/** Constant-time token check. */
function authorized(req, url) {
  const got = String(req.headers["x-remote-token"] || url.searchParams.get("t") || "");
  const want = opts.token;
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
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
  const line = `data: ${JSON.stringify(c)}\n\n`;
  for (const res of clients) if (res !== except) res.write(line);
}

async function serveStatic(res, url) {
  let rel = decodeURIComponent(url.pathname);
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
    send(res, 200, data, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-cache" });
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
  for (const k of ["authorization", "content-type", "accept", "mcp-session-id", "mcp-protocol-version"]) if (req.headers[k]) headers[k] = req.headers[k];
  // The phone has no API key: add this computer's key for calls to the configured API.
  const key = opts.getKey();
  const base = opts.getBaseUrl().replace(/\/+$/, "");
  if (key && target.href.startsWith(base + "/") && !/^Bearer\s+\S+/.test(headers.authorization || "")) headers.authorization = "Bearer " + key;
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  try {
    const r = await net.fetch(target.href, { method: req.method, headers, body: body && body.length ? body : undefined, signal: ac.signal });
    const out = {};
    for (const [k, v] of r.headers) if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) out[k] = v;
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

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  if (!url.pathname.startsWith("/__remote__/")) {
    if (req.method !== "GET") return send(res, 405, "Method not allowed");
    return serveStatic(res, url);
  }
  if (!authorized(req, url)) return send(res, 401, { error: "Mã kết nối không đúng" });
  const route = url.pathname.slice("/__remote__/".length);
  try {
    if (route === "info") return send(res, 200, { host: os.hostname(), baseUrl: opts.getBaseUrl() });
    if (route === "db" && req.method === "GET") return send(res, 200, mirror);
    if (route === "db" && req.method === "POST") {
      const c = JSON.parse((await readBody(req)).toString("utf8"));
      if (!["put", "remove", "kv"].includes(c.op)) return send(res, 400, { error: "bad op" });
      applyToMirror(c);
      broadcast(c);
      opts.onChange(c); // into this computer's own database
      return send(res, 200, { ok: true });
    }
    if (route === "events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": hello\n\n");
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
      return send(res, 200, await opts.mcpSend(msg.server, msg.message) ?? null);
    }
    send(res, 404, { error: "not found" });
  } catch (e) {
    send(res, 500, { error: String(e && e.message || e) });
  }
}

function start(o) {
  stop();
  opts = o;
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => { handle(req, res).catch(() => { try { send(res, 500, "error"); } catch {} }); });
    server.on("error", (e) => { server = null; reject(e.code === "EADDRINUSE" ? new Error(`Cổng ${o.port} đang được dùng, hãy chọn cổng khác`) : e); });
    server.listen(o.port, o.bind || "0.0.0.0", () => resolve(status()));
  });
}

function stop() {
  for (const res of clients) res.end();
  clients.clear();
  if (server) server.close();
  server = null;
}

/** The computer's own page sends its data once, then every change. */
function setSnapshot(s) { mirror = { convs: s.convs || [], projects: s.projects || [], tasks: s.tasks || [], kv: s.kv || {}, hint: s.hint || {} }; }
function localChange(c) { applyToMirror(c); broadcast(c); }

module.exports = { start, stop, status, setSnapshot, localChange, newToken: () => crypto.randomBytes(18).toString("base64url") };
