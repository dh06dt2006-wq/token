// MCP servers that run as local commands (stdio transport), e.g.
//   npx -y @modelcontextprotocol/server-filesystem C:\work
// One process per server, newline-delimited JSON-RPC on stdin/stdout. The page speaks the
// protocol (js/features/mcp.js); this only moves messages.
"use strict";
const { spawn } = require("node:child_process");

const procs = new Map(); // server id → { child, pending: Map(id → {resolve, reject, timer}), key }
const TIMEOUT = 120_000;

/** "A=1; B=two" → {A: "1", B: "two"} */
function parseEnv(s) {
  const env = {};
  for (const part of String(s || "").split(/[;\n]/)) {
    const i = part.indexOf("=");
    if (i > 0) env[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return env;
}

/** Split a command line, honouring "double quotes" (Windows paths with spaces). */
function splitArgs(s) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || "")))) out.push(m[1] ?? m[2]);
  return out;
}

function start(server) {
  const key = JSON.stringify([server.command, server.args, server.env]);
  const cur = procs.get(server.id);
  if (cur && cur.key === key && cur.child.exitCode === null) return cur;
  if (cur) stop(server.id);

  const child = spawn(server.command, splitArgs(server.args), {
    env: { ...process.env, ...parseEnv(server.env) },
    stdio: ["pipe", "pipe", "pipe"],
    // npx/uvx are .cmd scripts on Windows and need a shell to start.
    shell: process.platform === "win32",
    windowsHide: true,
  });
  const p = { child, key, pending: new Map(), buf: "", stderr: "" };
  procs.set(server.id, p);

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    p.buf += chunk;
    let nl;
    while ((nl = p.buf.indexOf("\n")) >= 0) {
      const line = p.buf.slice(0, nl).trim();
      p.buf = p.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.method && msg.id !== undefined) { answerServer(p, msg); continue; }
      const w = p.pending.get(msg.id);
      if (w) { clearTimeout(w.timer); p.pending.delete(msg.id); w.resolve(msg); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { p.stderr = (p.stderr + d).slice(-2000); });
  const fail = (why) => {
    for (const [, w] of p.pending) { clearTimeout(w.timer); w.reject(new Error(why)); }
    p.pending.clear();
    if (procs.get(server.id) === p) procs.delete(server.id);
  };
  child.on("error", (e) => fail("Không chạy được lệnh “" + server.command + "”: " + e.message));
  child.on("exit", (code) => fail("Máy chủ MCP đã thoát (mã " + code + ")" + (p.stderr ? ": " + p.stderr.trim().split("\n").slice(-3).join(" ") : "")));
  return p;
}

/** Requests the server sends us (ping, roots/list…). */
function answerServer(p, msg) {
  let reply;
  if (msg.method === "ping") reply = { jsonrpc: "2.0", id: msg.id, result: {} };
  else if (msg.method === "roots/list") reply = { jsonrpc: "2.0", id: msg.id, result: { roots: [] } };
  else reply = { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not supported by client" } };
  p.child.stdin.write(JSON.stringify(reply) + "\n");
}

/** Send one JSON-RPC message; resolves with the response (or null for notifications). */
function send(server, message) {
  const p = start(server);
  return new Promise((resolve, reject) => {
    if (message.id === undefined) {
      p.child.stdin.write(JSON.stringify(message) + "\n", (e) => (e ? reject(e) : resolve(null)));
      return;
    }
    const timer = setTimeout(() => { p.pending.delete(message.id); reject(new Error("Máy chủ MCP không trả lời sau " + TIMEOUT / 1000 + " giây")); }, TIMEOUT);
    p.pending.set(message.id, { resolve, reject, timer });
    p.child.stdin.write(JSON.stringify(message) + "\n");
  });
}

function stop(id) {
  const p = procs.get(id);
  if (!p) return;
  procs.delete(id);
  try { p.child.kill(); } catch {}
}

const stopAll = () => { for (const id of [...procs.keys()]) stop(id); };

module.exports = { send, stop, stopAll, splitArgs, parseEnv };
