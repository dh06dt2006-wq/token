// Windows shell (desktop/, Electron) tests: the real Electron app against a local mock API.
// Run: npm run test:desktop   (on Linux without a display: xvfb-run -a npm run test:desktop)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { _electron } = require("playwright");
const DESKTOP = fileURLToPath(new URL("../desktop", import.meta.url));

let api, apiUrl, app, page, userData;
const seen = []; // requests the mock API received
const errors = [];

function startMockApi() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      seen.push({ path: req.url, auth: req.headers.authorization, type: req.headers["content-type"] || "", body: body.toString("utf8") });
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
  app = await _electron.launch({
    executablePath: createRequire(join(DESKTOP, "package.json"))("electron"),
    args: [DESKTOP, "--no-sandbox"],
    env: { ...process.env, FPTCHAT_USER_DATA: userData, FPTCHAT_TEST: "1", FPTCHAT_ALLOW_MULTI: "1" },
  });
  // The first load may already have saved default settings, so merge instead of "set if missing".
  await app.context().addInitScript((base) => {
    const s = JSON.parse(localStorage.getItem("fptchat.settings") || "{}");
    if (s.baseUrl !== base) localStorage.setItem("fptchat.settings", JSON.stringify({ ...s, baseUrl: base, model: "model-a" }));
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

test("no page errors", () => {
  assert.deepEqual(errors, []);
});
