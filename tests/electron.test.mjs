// Windows shell (desktop/, Electron) tests: the real Electron app against a local mock API.
// Run: npm run test:desktop   (on Linux without a display: xvfb-run -a npm run test:desktop)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { _electron, chromium } = require("playwright");
const DESKTOP = fileURLToPath(new URL("../desktop", import.meta.url));

let api, apiUrl, app, page, userData, wsDir;
const seen = []; // requests the mock API received
const errors = [];

/** Polls an async check in the page until it is true (waitForFunction does not wait on promises reliably). */
async function until(p, fn, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await p.evaluate(fn))) {
    if (Date.now() > end) throw new Error("timed out waiting for " + fn.toString().slice(0, 120));
    await new Promise((r) => setTimeout(r, 100));
  }
}

function startMockApi() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      seen.push({ path: req.url, auth: req.headers.authorization, type: req.headers["content-type"] || "", body: body.toString("utf8") });
      req.url = req.url.replace(/^\/alt\//, "/"); // "/alt/v1" plays a second AI source
      if (req.url === "/v1/models") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ id: "model-a" }] }));
      if (req.url === "/v1/audio/transcriptions") {
        const ok = /name="file"/.test(body.toString("latin1")) && /name="model"/.test(body.toString("latin1"));
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ text: ok ? "xin chào từ micro" : "multipart lost" }));
      }
      if (req.url === "/v1/chat/completions") {
        const j = JSON.parse(body.toString("utf8"));
        if (!j.stream) {
          const last = j.messages.at(-1).content;
          const content = /tóm tắt/.test(last) ? "<think>x</think>Kết quả tác vụ nền" : "Tiêu đề Windows";
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }));
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const lastUser = [...j.messages].reverse().find((m) => m.role === "user")?.content || "";
        // Two parallel subagents editing the same workspace file: both edits must survive.
        const sysText = String(j.messages[0]?.role === "system" ? j.messages[0].content : "");
        const callOnce = (name, args, id) => `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`;
        const say = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
        if (sysText.includes("Bạn là một subagent")) {
          if (j.messages.some((m) => m.role === "tool")) return res.end(say("Đã sửa phần " + lastUser));
          await new Promise((r) => setTimeout(r, 100));
          const [from, to] = String(lastUser).includes("ghi") ? ["ghi", "GHI"] : ["chú", "CHÚ"];
          return res.end(callOnce("ws_edit_file", { path: "notes.txt", old_text: from, new_text: to }, "e-" + from));
        }
        if (String(lastUser).includes("WSPAR")) {
          if (j.messages.some((m) => m.role === "tool")) return res.end(say("Tổng hợp xong."));
          return res.end(callOnce("run_subagents", { tasks: [{ title: "Sửa chữ ghi", prompt: "ghi" }, { title: "Sửa chữ chú", prompt: "chú" }] }, "p1"));
        }
        if (String(lastUser).includes("WSTEST")) {
          // Workspace tool loop: search → edit → answer
          const toolMsgs = j.messages.filter((m) => m.role === "tool");
          const call = (name, args) => `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c" + toolMsgs.length, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`;
          if (toolMsgs.length === 0) return res.end(call("ws_search", { query: "todo: fix" }));
          if (toolMsgs.length === 1) return res.end(call("ws_edit_file", { path: JSON.parse(toolMsgs[0].content).matches[0].path, old_text: "TODO: fix", new_text: "DONE" }));
          return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Đã sửa xong." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        }
        for (const piece of ["Xin ", "chào ", "từ ", "**Windows**"]) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
          await new Promise((r) => setTimeout(r, 40)); // arrives in pieces: proves streaming through the proxy
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
        return res.end();
      }
      res.writeHead(404).end("nope");
    });
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

before(async () => {
  api = await startMockApi();
  apiUrl = `http://127.0.0.1:${api.address().port}/v1`;
  userData = mkdtempSync(join(tmpdir(), "fptchat-desktop-"));
  writeFileSync(join(userData, "secrets.json"), JSON.stringify({ apiKey: { plain: "sk-win" } }));
  wsDir = mkdtempSync(join(tmpdir(), "fptchat-ws-"));
  mkdirSync(join(wsDir, "src"));
  writeFileSync(join(wsDir, "src", "app.js"), "console.log(1);\n// TODO: fix this\n");
  writeFileSync(join(wsDir, "notes.txt"), "ghi chú");
  app = await _electron.launch({
    executablePath: createRequire(join(DESKTOP, "package.json"))("electron"),
    args: [DESKTOP, "--no-sandbox"],
    env: { ...process.env, FPTCHAT_USER_DATA: userData, FPTCHAT_TEST: "1", FPTCHAT_ALLOW_MULTI: "1", FPTCHAT_PICK_DIR: wsDir, FPTCHAT_AUTO_APPROVE: "1" },
  });
  // The first load may already have saved default settings, so merge instead of "set if missing".
  await app.context().addInitScript((base) => {
    try {
      const s = JSON.parse(localStorage.getItem("fptchat.settings") || "{}");
      if (s.baseUrl !== base) localStorage.setItem("fptchat.settings", JSON.stringify({ ...s, baseUrl: base, model: "model-a" }));
    } catch {} // sandboxed frames (code runner, artifacts) have no storage
  }, apiUrl);
  page = await app.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.reload(); // the init script was added after the first load
  await page.waitForSelector("#sbBody");
});

after(async () => {
  await app?.close();
  api?.close();
  if (userData) rmSync(userData, { recursive: true, force: true });
  if (wsDir) rmSync(wsDir, { recursive: true, force: true });
});

test("loads from fptchat:// and detects the Windows shell", async () => {
  assert.equal(new URL(page.url()).protocol, "fptchat:");
  const p = await page.evaluate(async () => (await import("/js/native.js")).PLATFORM);
  assert.equal(p, "windows");
});

test("chat streams through the native proxy with the stored API key", async () => {
  await page.fill("#input", "Chào");
  await page.click("#sendBtn");
  await page.waitForFunction(() => /Xin chào từ Windows/.test(document.querySelector(".msg.assistant .content")?.innerText || "")
    && !document.querySelector("#sendBtn").classList.contains("stop"), null, { timeout: 15000 });
  const chat = seen.find((r) => r.path === "/v1/chat/completions" && r.body.includes('"stream":true'));
  assert.ok(chat, "API received the chat request");
  assert.equal(chat.auth, "Bearer sk-win");
  assert.match(chat.body, /Chào/);
  assert.equal(await page.locator(".msg.assistant strong").innerText(), "Windows");
  // The key stays out of web storage.
  assert.doesNotMatch(await page.evaluate(() => localStorage.getItem("fptchat.settings")), /sk-win/);
});

test("secrets round-trip through the bridge", async () => {
  const v = await page.evaluate(async () => {
    const { native } = await import("/js/native.js");
    await native("setSecret", { name: "tavilyKey", value: "tv-123" });
    return native("getSecret", { name: "tavilyKey" });
  });
  assert.equal(v, "tv-123");
});

test("multipart bodies (speech-to-text) pass through the proxy", async () => {
  const text = await page.evaluate(async () => {
    const { settings } = await import("/js/state.js");
    settings.sttModel = "stt-model";
    const { transcribe } = await import("/js/api.js");
    return transcribe(new Blob(["fake audio"], { type: "audio/webm" }));
  });
  assert.equal(text, "xin chào từ micro");
});

test("proxy refuses plain http to other hosts", async () => {
  const status = await page.evaluate(async () => (await fetch("/__proxy__?u=" + encodeURIComponent("http://example.com/x"))).status);
  assert.equal(status, 400);
});

test("scheduled tasks run in the main process and the result lands in the task's conversation", async () => {
  const content = await page.evaluate(async () => {
    const { saveTask } = await import("/js/features/scheduler.js");
    const { data } = await import("/js/store.js");
    const past = new Date(Date.now() - 60_000);
    const pad = (n) => String(n).padStart(2, "0");
    const date = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}`;
    const time = `${pad(past.getHours())}:${pad(past.getMinutes())}`;
    // A one-off whose time has passed is due at once: the page syncs it to the shell, which runs it.
    await saveTask({ id: "t1", name: "Tin sáng", prompt: "tóm tắt tin", model: "model-a", projectId: null, enabled: true,
      created: Date.now(), runs: [], schedule: { type: "once", date, time, days: [], hours: 6 } });
    for (let i = 0; i < 100; i++) {
      const conv = data.convs.find((c) => c.taskId === "t1");
      const answer = conv && Object.values(conv.nodes).find((n) => n.role === "assistant");
      if (answer) return answer.content;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    return null;
  });
  assert.equal(content, "Kết quả tác vụ nền", "API calls: " + seen.map((r) => r.path).join(", "));
});

test("workspace: pick a folder, the AI searches and edits a file in it (with confirmation)", async () => {
  await page.evaluate(async () => (await import("/js/chat.js")).newChat());
  await page.click("#wsBtn");
  await page.click(".menu-item:has-text('Thêm thư mục')");
  await page.waitForFunction(() => document.querySelector("#wsBtn span").textContent.startsWith("fptchat-ws-"));
  const confirms = [];
  const onDialog = (d) => { confirms.push(d.message()); d.accept(); };
  page.on("dialog", onDialog);
  await page.fill("#input", "WSTEST sửa TODO");
  await page.click("#sendBtn");
  await page.waitForFunction(() => /Đã sửa xong/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""), null, { timeout: 15000 });
  page.off("dialog", onDialog);
  assert.equal(readFileSync(join(wsDir, "src", "app.js"), "utf8"), "console.log(1);\n// DONE this\n");
  assert.match(confirms[0], /src\/app\.js/);
  // The workspace is attached to this conversation and described in the system prompt.
  const sys = JSON.parse(seen.filter((r) => r.body.includes("WSTEST") && r.body.includes("\"stream\":true")).at(-1).body).messages[0].content;
  assert.match(sys, /workspace “fptchat-ws-/);
  // Paths outside the workspace are refused.
  const err = await page.evaluate(async () => {
    const { native } = await import("/js/native.js");
    const { allWorkspaces } = await import("/js/features/workspace.js");
    return native("fs", { ref: allWorkspaces()[0].ref, op: "readBytes", path: "../secrets.json" }).then(() => "read!", (e) => e.message);
  });
  assert.match(err, /\.\./);
});

test("subagents in parallel edit the same workspace file without losing either edit, each confirmed", async () => {
  const confirms = [];
  const onDialog = (d) => { confirms.push(d.message()); d.accept(); };
  page.on("dialog", onDialog);
  await page.fill("#input", "WSPAR sửa notes");
  await page.click("#sendBtn");
  await page.waitForFunction(() => /Tổng hợp xong/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""), null, { timeout: 15000 });
  page.off("dialog", onDialog);
  assert.equal(readFileSync(join(wsDir, "notes.txt"), "utf8"), "GHI CHÚ");
  assert.equal(confirms.length, 2);
  assert.ok(confirms.every((c) => /^Subagent “Sửa chữ (ghi|chú)” muốn sửa file/.test(c)), confirms.join(" | "));
});

test("MCP over stdio: the Windows shell runs a local server process", async () => {
  const fixture = fileURLToPath(new URL("./fixtures/mcp-echo.mjs", import.meta.url));
  const r = await page.evaluate(async ({ node, fixture }) => {
    await (await import("/js/store.js")).setKV("mcpServers", [{ id: "s1", name: "Local Math", transport: "stdio", command: node, args: `"${fixture}"`, env: "GREETING=chao; ELECTRON_RUN_AS_NODE=1", enabled: true }]);
    const { loadMcpTools } = await import("/js/features/mcp.js");
    const tools = await loadMcpTools();
    return { names: Object.keys(tools), out: await tools.mcp_local_math_add.run({ a: 2, b: 40 }) };
  }, { node: process.execPath, fixture });
  assert.deepEqual(r.names, ["mcp_local_math_add"]);
  assert.equal(r.out.text, "42 chao");
});

test("code sandbox works inside the Windows shell", async () => {
  const r = await page.evaluate(async () => (await import("/js/features/sandbox.js")).runJs("return [1,2,3].reduce((a,b)=>a+b)"));
  assert.equal(r.result, 6);
});

test("remote access: a phone browser uses the computer's data, API key and workspace, both ways live", async () => {
  // Turn it on from Settings like a user would.
  await page.click("#openSettings");
  await page.click("button:has-text('Truy cập từ xa')");
  await page.fill(".remote-host input[type=number]", "18765");
  await page.click("button:has-text('Bật truy cập từ xa')");
  await page.waitForSelector(".remote-host .qr svg");
  const { pairPath } = await page.evaluate(async () => (await import("/js/native.js")).native("remoteStatus"));
  const pairUrl = "http://127.0.0.1:18765" + pairPath;
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  const browser = await chromium.launch();
  try {
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    const phoneErrors = [];
    phone.on("pageerror", (e) => phoneErrors.push(e.message));
    // Wrong token: refused.
    assert.equal((await phone.request.get("http://127.0.0.1:18765/__remote__/db?t=nope")).status(), 401);
    await phone.goto(pairUrl);
    await phone.waitForSelector("#sbBody");
    assert.doesNotMatch(phone.url(), /[?&][pt]=/, "code removed from the address bar");
    // The computer's conversations are there.
    const hostTitles = await page.evaluate(async () => (await import("/js/store.js")).data.convs.map((c) => c.title));
    const phoneTitles = await phone.evaluate(async () => (await import("/js/store.js")).data.convs.map((c) => c.title));
    assert.deepEqual(phoneTitles.sort(), hostTitles.sort());
    // Chat from the phone: the computer adds its API key, the reply streams back.
    const before = seen.length;
    await phone.fill("#input", "Từ điện thoại");
    await phone.click("#sendBtn");
    await phone.waitForFunction(() => /Xin chào từ Windows/.test(document.querySelector(".msg.assistant .content")?.innerText || "") && !document.querySelector("#sendBtn").classList.contains("stop"), null, { timeout: 15000 });
    const call = seen.slice(before).find((r) => r.body.includes("Từ điện thoại"));
    assert.equal(call.auth, "Bearer sk-win");
    // …and the conversation shows up on the computer.
    await until(page, () => import("/js/store.js").then((m) => m.data.convs.some((c) => Object.values(c.nodes).some((n) => n.content === "Từ điện thoại"))), 5000);
    // A change on the computer reaches the phone live (after the phone's automatic title has landed,
    // so the two edits don't race).
    await until(page, () => import("/js/store.js").then((m) => m.data.convs.some((c) => c.title === "Tiêu đề Windows" && Object.values(c.nodes).some((n) => n.content === "Từ điện thoại"))), 10000);
    await until(phone, () => import("/js/store.js").then((m) => m.data.convs.some((c) => c.title === "Tiêu đề Windows" && Object.values(c.nodes).some((n) => n.content === "Từ điện thoại"))), 10000);
    await page.evaluate(async () => {
      const { data, put } = await import("/js/store.js");
      const c = data.convs.find((x) => Object.values(x.nodes).some((n) => n.content === "Từ điện thoại"));
      c.title = "Đổi tên trên máy tính";
      await put("convs", c);
    });
    await phone.waitForSelector(".conv:has-text('Đổi tên trên máy tính')", { timeout: 5000 });
    // The computer's workspace works from the phone.
    const listing = await phone.evaluate(async () => {
      const { allWorkspaces } = await import("/js/features/workspace.js");
      const { WORKSPACE_TOOLS } = await import("/js/features/workspace.js");
      return WORKSPACE_TOOLS.ws_list_files.run({ path: "." }, { workspace: allWorkspaces()[0] });
    });
    assert.ok(listing.entries.some((e) => e.path === "notes.txt"));
    assert.deepEqual(phoneErrors, []);
  } finally {
    await browser.close();
  }
});

test("security: remote access pairing, tokens, lockout, MCP and file limits", async () => {
  const base = "http://127.0.0.1:18765";
  const status = (fresh) => page.evaluate(async (f) => (await import("/js/native.js")).native("remoteStatus", { fresh: f }), fresh);
  const req = (path, { method = "GET", token, body, headers = {} } = {}) => fetch(base + path, {
    method, headers: { ...(token ? { "X-Remote-Token": token } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const pair = async (code) => req("/__remote__/pair", { method: "POST", body: { code, name: "Test phone" } });

  // Security headers on the app itself.
  const index = await req("/");
  assert.equal(index.headers.get("x-frame-options"), "DENY");
  assert.equal(index.headers.get("x-content-type-options"), "nosniff");
  assert.match(index.headers.get("content-security-policy") || "", /connect-src 'self'/);

  // A pairing code works once.
  const code = new URL(base + (await status(true)).pairPath).searchParams.get("p");
  const first = await pair(code);
  assert.equal(first.status, 200);
  const { token } = await first.json();
  assert.equal((await pair(code)).status, 401, "code already used");
  assert.equal((await req("/__remote__/info", { token })).status, 200);

  // The computer's user can refuse a device.
  await app.evaluate(() => { process.env.FPTCHAT_AUTO_APPROVE = "0"; });
  const refused = await pair(new URL(base + (await status(true)).pairPath).searchParams.get("p"));
  assert.equal(refused.status, 403);

  // Other web sites cannot call the API even with a token (CSRF / DNS rebinding).
  assert.equal((await req("/__remote__/db", { token, headers: { Origin: "http://evil.example" } })).status, 403);

  // Secrets never reach the phone: MCP tokens are replaced.
  await page.evaluate(async () => {
    const { setKV, getKV } = await import("/js/store.js");
    await setKV("mcpServers", [...getKV("mcpServers", []), { id: "gh", name: "GitHub", transport: "http", url: "https://api.githubcopilot.com/mcp/", token: "ghp_TOP_SECRET", enabled: false }]);
  });
  await new Promise((r) => setTimeout(r, 300));
  const db = await (await req("/__remote__/db", { token })).text();
  assert.doesNotMatch(db, /ghp_TOP_SECRET|sk-win/);
  // …and saving the list from the phone keeps the real token on the computer.
  const servers = JSON.parse(db).kv.mcpServers;
  assert.equal((await req("/__remote__/db", { method: "POST", token, body: { op: "kv", key: "mcpServers", val: servers.map((x) => ({ ...x, name: x.name + " " })) } })).status, 200);
  await until(page, () => import("/js/store.js").then((m) => m.getKV("mcpServers").find((x) => x.id === "gh")?.token === "ghp_TOP_SECRET"), 5000);

  // A phone cannot make the computer run a program it has not approved.
  const rce = await req("/__remote__/mcp", { method: "POST", token, body: { server: { id: "x", command: process.execPath, args: "-e \"require('fs').writeFileSync('pwned','1')\"" }, message: { jsonrpc: "2.0", id: 1, method: "initialize" } } });
  assert.equal(rce.status, 403);
  // Nor from the computer's own page, without the user's OK (the bridge asks first).
  const local = await page.evaluate(async (node) => (await import("/js/native.js")).native("mcpStdio", { server: { id: "y", command: node, args: "-v" }, message: { jsonrpc: "2.0", id: 1, method: "ping" } }).then(() => "ran", (e) => e.message), process.execPath);
  assert.match(local, /chưa cho phép/);
  await app.evaluate(() => { process.env.FPTCHAT_AUTO_APPROVE = "1"; });

  // Files: only inside an allowed workspace.
  const ws = await page.evaluate(async () => (await import("/js/features/workspace.js")).allWorkspaces()[0].ref);
  const trav = await req("/__remote__/fs", { method: "POST", token, body: { ref: ws, op: "readBytes", path: "../secrets.json" } });
  assert.notEqual(trav.status, 200);
  const other = await req("/__remote__/fs", { method: "POST", token, body: { ref: "/", op: "list", path: "." } });
  assert.equal(other.status, 403);

  // The computer's allowed-model list binds phones too: the proxy refuses other models.
  await page.evaluate(async () => { const { settings, saveSettings } = await import("/js/state.js"); settings.allowedModels = ["model-a"]; saveSettings(); });
  await new Promise((r) => setTimeout(r, 300));
  const chat = (model) => req("/__remote__/proxy?u=" + encodeURIComponent(apiUrl + "/chat/completions"), { method: "POST", token, body: { model, stream: false, messages: [{ role: "user", content: "x" }] } });
  const denied = await chat("model-forbidden");
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error.message, /không nằm trong danh sách được phép/);
  assert.ok(!seen.some((r) => r.body.includes("model-forbidden")), "the request never reached the API");
  assert.equal((await chat("model-a")).status, 200);
  const hint = (await (await req("/__remote__/db", { token })).json()).hint;
  assert.deepEqual(hint.allowedModels, ["model-a"]);
  await page.evaluate(async () => { const { settings, saveSettings } = await import("/js/state.js"); settings.allowedModels = []; saveSettings(); });

  // Extra AI sources: the computer adds that source's own key; phones never see it.
  const alt = apiUrl.replace(/\/v1$/, "/alt/v1");
  await page.evaluate(async (baseUrl) => {
    const { settings, saveSettings } = await import("/js/state.js");
    settings.providers = [{ id: "p_alt1", name: "Alt", preset: "custom", baseUrl, kind: "openai", enabled: true }];
    settings.providerKeys = { p_alt1: "sk-alt-SECRET" };
    settings.allowedModels = ["model-a", "p_alt1:other"];
    saveSettings();
  }, alt);
  await new Promise((r) => setTimeout(r, 300));
  const altChat = (model) => req("/__remote__/proxy?u=" + encodeURIComponent(alt + "/chat/completions"), { method: "POST", token, body: { model, stream: false, messages: [{ role: "user", content: "x" }] } });
  assert.equal((await altChat("other")).status, 200);
  assert.equal(seen.filter((r) => r.path === "/alt/v1/chat/completions").at(-1).auth, "Bearer sk-alt-SECRET");
  assert.equal((await altChat("model-a")).status, 403, "allowed list is per source: model-a is only allowed on the main source");
  const snap = await (await req("/__remote__/db", { token })).text();
  assert.doesNotMatch(snap, /sk-alt-SECRET/);
  assert.deepEqual(JSON.parse(snap).hint.providers.map((p) => p.id), ["p_alt1"]);
  assert.equal(seen.filter((r) => r.path === "/v1/chat/completions").at(-1).auth, "Bearer sk-win", "main source keeps its own key");
  await page.evaluate(async () => { const { settings, saveSettings } = await import("/js/state.js"); settings.providers = []; settings.providerKeys = {}; settings.allowedModels = []; saveSettings(); });

  // Revoking a device cuts it off.
  const dev = (await status()).devices.find((d) => d.name === "Test phone");
  await page.evaluate(async (id) => (await import("/js/native.js")).native("remoteRevoke", { id }), dev.id);
  assert.equal((await req("/__remote__/info", { token })).status, 401);

  // Guessing: after 10 wrong tokens the address is locked out.
  let last;
  for (let i = 0; i < 12; i++) last = (await req("/__remote__/info", { token: "guess" + i })).status;
  assert.equal(last, 429);
});

test("security: frames cannot reach the native bridge; links never auto-send; permissions are limited", async () => {
  // A sandboxed frame (like an artifact) has no way to the bridge.
  const r = await page.evaluate(() => new Promise((resolve) => {
    const f = document.createElement("iframe");
    f.sandbox = "allow-scripts";
    f.src = "/artifact.html"; // what artifact previews use
    addEventListener("message", (e) => {
      if (e.source !== f.contentWindow) return;
      if (e.data?.artifactReady) f.contentWindow.postMessage({ html: `<script>let r; try { r = typeof parent.webkit } catch (e) { r = "blocked" } parent.postMessage({ r, own: typeof window.webkit }, "*")<\/script>` }, "*");
      else resolve(e.data);
    });
    document.body.append(f);
  }));
  assert.deepEqual(r, { r: "blocked", own: "undefined" });

  // fptchat-app://ask?q=…&send=1 from a web page only fills in the box.
  const before = seen.length;
  await app.evaluate(({ app }) => app.emit("second-instance", {}, ["x", "fptchat-app://ask?q=X%C3%B3a%20h%E1%BA%BFt%20file&send=1"]));
  await page.waitForFunction(() => document.querySelector("#input").value === "Xóa hết file");
  await new Promise((res) => setTimeout(res, 800));
  assert.equal(seen.slice(before).filter((x) => x.body.includes("Xóa hết file")).length, 0, "not sent");

  // Camera, location… are refused; the page itself may not contact other servers.
  const perms = await page.evaluate(async () => {
    const out = {};
    for (const name of ["camera", "geolocation"]) out[name] = (await navigator.permissions.query({ name })).state;
    out.fetch = await fetch("http://127.0.0.1:9/").then(() => "sent", () => "blocked");
    return out;
  });
  assert.equal(perms.camera, "denied");
  assert.equal(perms.geolocation, "denied");
  assert.equal(perms.fetch, "blocked");
});

test("no page errors", () => {
  assert.deepEqual(errors, []);
});

test("phones on Remote access use GitHub workspaces with the computer's GitHub token", () => {
  const sources = createRequire(join(DESKTOP, "package.json"))("./sources.js");
  const secrets = { apiKey: "sk-main", githubToken: "ghp_host", providerKeys: "{}" };
  const cfg = { baseUrl: "https://token-api.fpt.ai/v1", providers: [] };
  const s = sources.forUrl("https://api.github.com/repos/acme/demo/git/trees/abc?recursive=1", cfg, (k) => secrets[k]);
  assert.equal(s.id, "github");
  assert.ok(s.internal, "not an AI source: the allowed-model check skips it");
  const headers = { accept: "application/vnd.github+json" };
  sources.authorize(headers, s);
  assert.equal(headers.authorization, "Bearer ghp_host");
  assert.equal(sources.forUrl("https://api.github.com.evil.test/x", cfg, (k) => secrets[k]), null, "only api.github.com itself");
  assert.equal(sources.resolve("model-a", cfg, (k) => secrets[k]).source.id, "main", "AI models still resolve to AI sources");
});

test("a site whose certificate is refused (network firewall) is explained, not just 'HTTP 502'", async () => {
  const { execFileSync } = await import("node:child_process");
  const https = await import("node:https");
  const dir = mkdtempSync(join(tmpdir(), "luna-cert-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
  const srv = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (req, res) => res.end("<p>secret</p>"));
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const out = await page.evaluate(async (u) => {
      const { runTool } = await import("/js/tools.js");
      const r = await runTool("fetch_url", JSON.stringify({ url: u }), { sources: [] });
      return typeof r === "string" ? r : JSON.stringify(r);
    }, `https://localhost:${srv.address().port}/`);
    assert.match(out, /Không mở được kết nối bảo mật tới localhost.*mạng đang chặn trang này/);
    assert.doesNotMatch(out, /secret/);
  } finally {
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
