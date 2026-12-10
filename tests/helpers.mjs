// Test helpers: a tiny static server for the app and a mock OpenAI-compatible API (via page.route).
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/json", ".woff2": "font/woff2" };

export function startServer(port = 0) {
  const server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = normalize(join(ROOT, p));
    if (!file.startsWith(ROOT)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

const sse = (chunks) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
const textChunks = (text, finish = "stop", extra = {}) => [
  ...text.match(/[\s\S]{1,6}/g).map((c) => ({ choices: [{ delta: { content: c } }] })),
  { choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 42, total_tokens: 52 }, ...extra },
];

/**
 * Mock API. Behaviour is chosen from the last user message:
 *   "TOOL"  -> first a calculator tool call, then an answer using the tool result
 *   "LONG"  -> stops with finish_reason "length"
 *   "ERR"   -> HTTP 500
 *   "MERMAID" -> answer containing a mermaid block
 *   "CALLTOOL {"name":…,"args":{…}}" -> calls that tool once, then answers "Xong: <tool result>"
 *   "ECHO:<text>" -> answers exactly <text> (a model that was manipulated into writing an attack)
 * Non-streaming requests (title generation) return {title}.
 */
/**
 * In-memory GitHub (REST API subset used by GitHub workspaces). Repo acme/demo, branches main and dev.
 * Exposed to tests as `log.gh`: { refs, commits, trees, blobs, calls, failCommit, failPull }.
 */
function mockGitHub(page, log) {
  let n = 0;
  const id = () => (++n).toString(16).padStart(40, "0");
  const g = { refs: {}, commits: {}, trees: {}, blobs: {}, calls: [], failCommit: 0, pulls: [] };
  const blob = (text) => { const sha = id(); g.blobs[sha] = Buffer.from(text).toString("base64"); return sha; };
  const tree = (entries) => { const sha = id(); g.trees[sha] = entries; return sha; };
  const commit = (treeSha, parents, message) => { const sha = id(); g.commits[sha] = { tree: treeSha, parents, message }; return sha; };
  const t0 = tree([
    { path: "README.md", type: "blob", sha: blob("# Demo\n"), size: 7 },
    { path: "src/app.js", type: "blob", sha: blob("console.log(1);\n// TODO: fix this\n"), size: 34 },
  ]);
  g.refs["heads/main"] = commit(t0, [], "init");
  g.refs["heads/dev"] = g.refs["heads/main"];
  g.text = (commitSha, path) => { const e = g.trees[g.commits[commitSha].tree].find((x) => x.path === path); return e && Buffer.from(g.blobs[e.sha], "base64").toString(); };
  log.gh = g;
  return page.route("**/api.github.com/**", async (r) => {
    const req = r.request();
    const u = new URL(req.url());
    const p = u.pathname;
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    g.calls.push({ method, path: p, auth: req.headers().authorization, version: req.headers()["x-github-api-version"], body });
    const json = (status, j) => r.fulfill({ status, json: j });
    if (req.headers().authorization !== "Bearer ghp_test") return json(401, { message: "Bad credentials" });
    if (p === "/user") return json(200, { login: "tester" });
    const m = /^\/repos\/acme\/demo(\/.*)?$/.exec(p);
    if (!m) return json(404, { message: "Not Found" });
    const rest = m[1] || "";
    if (!rest) return json(200, { default_branch: "main", private: true, permissions: { push: true }, html_url: "https://github.com/acme/demo" });
    if (rest.startsWith("/branches")) return json(200, Object.keys(g.refs).map((k) => ({ name: k.slice(6) })));
    let x;
    if ((x = /^\/git\/ref\/(heads\/.+)$/.exec(rest))) {
      const sha = g.refs[decodeURIComponent(x[1])];
      return sha ? json(200, { object: { sha } }) : json(404, { message: "Not Found" });
    }
    if (rest === "/git/refs" && method === "POST") {
      const k = body.ref.replace(/^refs\//, "");
      if (g.refs[k]) return json(422, { message: "Reference already exists" });
      g.refs[k] = body.sha;
      return json(201, { ref: body.ref, object: { sha: body.sha } });
    }
    if ((x = /^\/git\/refs\/(heads\/.+)$/.exec(rest)) && method === "PATCH") {
      const k = decodeURIComponent(x[1]);
      if (g.failCommit) { g.failCommit--; return json(403, { message: "Resource not accessible by personal access token" }); }
      if (!body.force && g.commits[body.sha].parents[0] !== g.refs[k]) return json(422, { message: "Update is not a fast forward" });
      g.refs[k] = body.sha;
      return json(200, { object: { sha: body.sha } });
    }
    if ((x = /^\/git\/commits\/(\w+)$/.exec(rest))) {
      const c = g.commits[x[1]];
      return c ? json(200, { sha: x[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message }) : json(404, { message: "Not Found" });
    }
    if ((x = /^\/git\/trees\/(\w+)$/.exec(rest))) return json(200, { sha: x[1], tree: g.trees[x[1]], truncated: false });
    if ((x = /^\/git\/blobs\/(\w+)$/.exec(rest))) return json(200, { sha: x[1], content: g.blobs[x[1]], encoding: "base64" });
    if (rest === "/git/blobs" && method === "POST") {
      const sha = id();
      g.blobs[sha] = body.encoding === "base64" ? body.content : Buffer.from(body.content).toString("base64");
      return json(201, { sha });
    }
    if (rest === "/git/trees" && method === "POST") {
      const merged = new Map((g.trees[body.base_tree] || []).map((e) => [e.path, e]));
      for (const e of body.tree) merged.set(e.path, { path: e.path, type: "blob", sha: e.sha, size: Buffer.from(g.blobs[e.sha], "base64").length });
      return json(201, { sha: tree([...merged.values()]) });
    }
    if (rest === "/git/commits" && method === "POST") return json(201, { sha: commit(body.tree, body.parents, body.message) });
    if (rest.startsWith("/pulls") && method === "POST") {
      g.pulls.push(body);
      return json(201, { number: g.pulls.length, html_url: "https://github.com/acme/demo/pull/" + g.pulls.length });
    }
    return json(404, { message: "Not Found" });
  });
}

export async function mockApi(page, log = []) {
  await mockGitHub(page, log);
  await page.route("**/api.tavily.com/search", async (r) => {
    const { query } = JSON.parse(r.request().postData());
    log.push({ tavily: query });
    r.fulfill({ json: { results: [{ title: `Kết quả cho ${query}`, url: `https://example.com/${encodeURIComponent(query)}`, content: `Nội dung về ${query}.` }] } });
  });
  // A second OpenAI-compatible source and Claude's Messages API (extra sources).
  await page.route("**/llm.example.test/v1/models", (r) => { log.push({ second: "models", auth: r.request().headers().authorization }); r.fulfill({ json: { data: [{ id: "other-1" }, { id: "models/other-2" }] } }); });
  await page.route("**/llm.example.test/v1/chat/completions", (r) => {
    const body = JSON.parse(r.request().postData());
    log.push({ second: "chat", auth: r.request().headers().authorization, body });
    r.fulfill({ headers: { "content-type": "text/event-stream" }, body: sse(textChunks(`Nguồn hai trả lời (${body.model}).`)) });
  });
  await page.route("**/down.example.test/**", (r) => r.abort("failed"));
  await page.route("**/api.anthropic.com/v1/models", (r) => { log.push({ claude: "models", key: r.request().headers()["x-api-key"] }); r.fulfill({ json: { data: [{ id: "claude-test-1", type: "model" }] } }); });
  await page.route("**/api.anthropic.com/v1/messages", (r) => {
    const h = r.request().headers();
    const body = JSON.parse(r.request().postData());
    log.push({ claude: "messages", key: h["x-api-key"], version: h["anthropic-version"], body });
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const last = body.messages.at(-1);
    const text = typeof last.content === "string" ? last.content : last.content.map((b) => b.text || "").join("");
    const done = (stop, out) => ev("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: out } }) + ev("message_stop", {});
    if (!body.stream) return r.fulfill({ json: { content: [{ type: "text", text: "Tiêu đề Claude" }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 3 } } });
    let out = ev("message_start", { message: { usage: { input_tokens: 30 } } });
    if (/CUT/.test(text)) { // cut off in the middle of a tool call: no message_stop
      out += ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_x", name: "calculator", input: {} } })
        + ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: '{"expres' } });
      return r.fulfill({ headers: { "content-type": "text/event-stream" }, body: out });
    }
    const anyText = body.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((b) => b.text || "").join(""))).join(" ");
    if (/TOOLLOOP/.test(anyText) && body.tool_choice?.type !== "none") {
      out += ev("content_block_start", { index: 0, content_block: { type: "tool_use", id: "toolu_l" + body.messages.length, name: "get_current_datetime", input: {} } })
        + ev("content_block_stop", { index: 0 }) + done("tool_use", 5);
      return r.fulfill({ headers: { "content-type": "text/event-stream" }, body: out });
    }
    if (/TOOLLOOP/.test(anyText)) {
      const n = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result").length;
      out += ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) + ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: `Tổng hợp Claude: đã gọi ${n} lần` } }) + ev("content_block_stop", { index: 0 }) + done("end_turn", 5);
      return r.fulfill({ headers: { "content-type": "text/event-stream" }, body: out });
    }
    if (/CALC/.test(text) && !body.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result"))) {
      out += ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }) + ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Để tính. " } }) + ev("content_block_stop", { index: 0 })
        + ev("content_block_start", { index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "calculator", input: {} } })
        + ev("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '{"expression":' } })
        + ev("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '"6*7"}' } })
        + ev("content_block_stop", { index: 1 }) + done("tool_use", 20);
    } else {
      const tr = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
      const answer = tr ? `Kết quả Claude: ${typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content)}` : `Claude trả lời (${body.model}).`;
      out += ev("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } }) + ev("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "ngẫm" } }) + ev("content_block_stop", { index: 0 })
        + ev("content_block_start", { index: 1, content_block: { type: "text", text: "" } })
        + answer.match(/[\s\S]{1,8}/g).map((t) => ev("content_block_delta", { index: 1, delta: { type: "text_delta", text: t } })).join("")
        + ev("content_block_stop", { index: 1 }) + done("end_turn", 12);
    }
    r.fulfill({ headers: { "content-type": "text/event-stream" }, body: out });
  });
  await page.route("**/token-api.fpt.ai/v1/models", (r) => r.fulfill({ json: { data: [{ id: "model-a" }, { id: "model-b" }, { id: "flux-image" }] } }));
  await page.route("**/token-api.fpt.ai/v1/images/generations", (r) => r.fulfill({ json: { data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=" }] } }));
  await page.route("**/token-api.fpt.ai/v1/chat/completions", async (r) => {
    const body = JSON.parse(r.request().postData());
    log.push(body);
    const msgs = body.messages;
    const lastUser = [...msgs].reverse().find((m) => m.role === "user");
    const text = typeof lastUser.content === "string" ? lastUser.content : lastUser.content[0].text;
    const sys = msgs[0]?.role === "system" ? String(msgs[0].content) : "";
    const reply = (content) => r.fulfill({ json: { choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } } });
    if (!body.stream && sys.includes("Lập kế hoạch nghiên cứu")) return reply('<think>lập kế hoạch</think>```json\n{"queries": ["xe điện Việt Nam 2026", "EV battery prices"]}\n```');
    if (!body.stream && sys.includes("Đánh giá xem các kết quả")) return reply('{"enough": false, "queries": ["trạm sạc xe điện"]}');
    if (!body.stream && sys.includes("Bạn là biên tập viên")) return reply("```\nĐOẠN ĐÃ SỬA\n```");
    if (!body.stream) return reply("Tiêu đề thử nghiệm");
    // Parallel subagents. The main model hands out work; each subagent is recognised by its system prompt.
    if (sys.includes("Bạn là một subagent")) {
      const t0 = Date.now();
      await new Promise((res) => setTimeout(res, 300)); // slow enough to see whether they overlap
      log.push({ sub: text, start: t0, end: Date.now(), tools: (body.tools || []).map((t) => t.function.name) });
      if (text.includes("FAILSUB")) return r.fulfill({ status: 500, json: { error: { message: "subagent boom" } } });
      const sse2 = { "content-type": "text/event-stream" };
      if (text.includes("CALCSUB") && !msgs.some((m) => m.role === "tool")) {
        return r.fulfill({ headers: sse2, body: sse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "s1", type: "function", function: { name: "calculator", arguments: '{"expression":"6*7"}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ]) });
      }
      const toolMsg = msgs.find((m) => m.role === "tool");
      return r.fulfill({ headers: sse2, body: sse(textChunks(toolMsg ? `Đã tính: ${JSON.parse(toolMsg.content).result}` : `Kết quả cho: ${text}`)) });
    }
    if (body.stream && msgs.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("SUBAGENTS"))) {
      const toolMsg = msgs.find((m) => m.role === "tool");
      const h = { "content-type": "text/event-stream" };
      if (toolMsg) return r.fulfill({ headers: h, body: sse(textChunks("Tổng hợp: " + toolMsg.content.slice(0, 1500))) });
      const tasks = [{ title: "Việc A", prompt: "Làm việc A" }, { title: "Việc B", prompt: "CALCSUB tính 6*7" }, { title: "Việc C", prompt: text.includes("FAIL") ? "FAILSUB việc C" : "Làm việc C" }];
      return r.fulfill({ headers: h, body: sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "m1", type: "function", function: { name: "run_subagents", arguments: JSON.stringify({ tasks }) } }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ]) });
    }
    if (sys.includes("chuyên gia nghiên cứu")) return r.fulfill({ headers: { "content-type": "text/event-stream" }, body: sse(textChunks("## Tóm tắt\n\nThị trường xe điện tăng nhanh [1], giá pin giảm [2], trạm sạc mở rộng [3].")) });
    if (text.includes("ERR")) return r.fulfill({ status: 500, json: { error: { message: "boom" } } });
    const headers = { "content-type": "text/event-stream" };
    // A model that never stops calling tools. tool_choice "none" (or no tools at all) makes it answer.
    if (msgs.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("TOOLLOOP"))) {
      const loop = msgs.findLast((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("TOOLLOOP")).content;
      if (loop.includes("NOCHOICE") && body.tool_choice) return r.fulfill({ status: 400, json: { error: { message: "tool_choice is not supported" } } });
      if (body.tools?.length && body.tool_choice !== "none") {
        return r.fulfill({ headers, body: sse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "l" + msgs.length, type: "function", function: { name: "get_current_datetime", arguments: "{}" } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ]) });
      }
      const n = msgs.filter((m) => m.role === "tool").length + msgs.filter((m) => typeof m.content === "string" && m.content.startsWith("Kết quả công cụ")).length;
      return r.fulfill({ headers, body: sse(textChunks(`Tổng hợp: đã gọi ${n} lần`)) });
    }
    const call = text.match(/CALLTOOL (\{.*\})/);
    if (call) {
      const spec = JSON.parse(call[1]);
      const toolMsg = msgs.find((m) => m.role === "tool");
      if (!toolMsg) {
        return r.fulfill({ headers, body: sse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: spec.name, arguments: JSON.stringify(spec.args || {}) } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ]) });
      }
      return r.fulfill({ headers, body: sse(textChunks("Xong: " + toolMsg.content.slice(0, 300))) });
    }
    if (text.includes("TOOL")) {
      const toolMsg = msgs.find((m) => m.role === "tool");
      if (!toolMsg) {
        return r.fulfill({ headers, body: sse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "calculator", arguments: "" } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"expression":' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"6*7"}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ]) });
      }
      return r.fulfill({ headers, body: sse(textChunks(`Kết quả là ${JSON.parse(toolMsg.content).result}.`)) });
    }
    if (msgs.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("LONG"))) {
      const cont = msgs.at(-1).content.startsWith("Tiếp tục");
      return r.fulfill({ headers, body: sse(cont ? textChunks(" phần hai.") : textChunks("Phần một", "length")) });
    }
    // Endings without an answer: the connection is cut, thinking eats every token, a content filter.
    if (msgs.some((m) => m.role === "user" && typeof m.content === "string" && m.content.includes("CUT"))) {
      if (String(msgs.at(-1).content).startsWith("Tiếp tục")) return r.fulfill({ headers, body: sse(textChunks(" và phần còn lại.")) });
      return r.fulfill({ headers, body: ["<think>đang ng", "hĩ rất lâu"].map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join("") });
    }
    if (text.includes("THINKONLY")) return r.fulfill({ headers, body: sse([{ choices: [{ delta: { reasoning_content: "suy nghĩ mãi" } }] }, { choices: [{ delta: {}, finish_reason: "length" }] }]) });
    if (text.includes("FILTER")) return r.fulfill({ headers, body: sse([{ choices: [{ delta: {}, finish_reason: "content_filter" }] }]) });
    if (text.startsWith("ECHO:")) return r.fulfill({ headers, body: sse(textChunks(text.slice(5))) });
    if (text.includes("MERMAID")) return r.fulfill({ headers, body: sse(textChunks("Sơ đồ:\n\n```mermaid\ngraph TD; A-->B\n```\n")) });
    const answer = `<think>suy nghĩ</think>Trả lời từ **${body.model}** (${msgs.length} msg). Công thức $E=mc^2$.\n\n\`\`\`python\nprint("hi")\n\`\`\``;
    return r.fulfill({ headers, body: sse(textChunks(answer)) });
  });
}

/** Open the app with an API key preset. */
export async function openApp(browser, url, { settings = {}, viewport, device, init } = {}) {
  const ctx = await browser.newContext(device || { viewport: viewport || { width: 1280, height: 900 } });
  await ctx.addInitScript((s) => {
    try {
      if (!localStorage.getItem("fptchat.settings")) localStorage.setItem("fptchat.settings", JSON.stringify(s));
    } catch {} // sandboxed iframes (artifact previews) have no storage
  }, { apiKey: "sk-test", model: "model-a", ...settings });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/favicon|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  const log = [];
  await mockApi(page, log);
  await page.goto(url);
  await page.waitForSelector("#sbBody");
  return { ctx, page, errors, log };
}

export async function sendMessage(page, text) {
  await page.fill("#input", text);
  await page.click("#sendBtn");
  await page.waitForFunction(() => !document.querySelector("#sendBtn").classList.contains("stop") && document.querySelectorAll(".msg.assistant .content").length > 0, null, { timeout: 10000 });
}

/** A private, initially empty GitHub repo acme/luna-sync shared by every page given the same `repo` object (two "devices"). */
export function syncRepo() {
  let n = 0;
  return { n: () => (++n).toString(16).padStart(40, "s"), refs: {}, commits: {}, trees: {}, blobs: {}, calls: [], race: 0, created: [] };
}
export function mockSyncRepo(page, g) {
  const json = (r, status, j) => r.fulfill({ status, json: j });
  const files = (sha) => g.trees[g.commits[sha].tree];
  g.read = () => { const h = g.refs.main; return h ? Object.fromEntries(files(h).map((e) => [e.path, Buffer.from(g.blobs[e.sha], "base64")])) : {}; };
  return page.route("**/api.github.com/**", async (r) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    const method = req.method();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (p === "/user/repos" && method === "POST") { g.created.push(body); return json(r, 201, { full_name: "tester/" + body.name, private: body.private }); }
    const m = /^\/repos\/acme\/luna-sync(\/.*)?$/.exec(p);
    if (!m) return r.fallback();
    g.calls.push({ method, path: p });
    if (req.headers().authorization !== "Bearer ghp_test") return json(r, 401, { message: "Bad credentials" });
    const rest = m[1] || "";
    let x;
    if (!rest) return json(r, 200, { default_branch: "main", private: true, permissions: { push: true } });
    if (rest === "/git/ref/heads/main") return g.refs.main ? json(r, 200, { object: { sha: g.refs.main } }) : json(r, 409, { message: "Git Repository is empty." });
    if (rest === "/contents/v1/meta.json" && method === "PUT") {
      if (g.refs.main) return json(r, 422, { message: "sha wasn't supplied" });
      const b = g.n(); g.blobs[b] = body.content;
      const t = g.n(); g.trees[t] = [{ path: "v1/meta.json", type: "blob", sha: b }];
      const c = g.n(); g.commits[c] = { tree: t, parents: [] };
      g.refs.main = c;
      return json(r, 201, { commit: { sha: c } });
    }
    if ((x = /^\/git\/commits\/(\w+)$/.exec(rest))) return json(r, 200, { sha: x[1], tree: { sha: g.commits[x[1]].tree } });
    if ((x = /^\/git\/trees\/(\w+)$/.exec(rest))) return json(r, 200, { sha: x[1], tree: g.trees[x[1]], truncated: false });
    if ((x = /^\/git\/blobs\/(\w+)$/.exec(rest))) return json(r, 200, { sha: x[1], content: g.blobs[x[1]], encoding: "base64" });
    if (rest === "/git/blobs" && method === "POST") { const s = g.n(); g.blobs[s] = body.content; return json(r, 201, { sha: s }); }
    if (rest === "/git/trees" && method === "POST") {
      const merged = new Map((g.trees[body.base_tree] || []).map((e) => [e.path, e]));
      for (const e of body.tree) if (e.sha === null) merged.delete(e.path); else merged.set(e.path, { path: e.path, type: "blob", sha: e.sha });
      const s = g.n(); g.trees[s] = [...merged.values()]; return json(r, 201, { sha: s });
    }
    if (rest === "/git/commits" && method === "POST") { const s = g.n(); g.commits[s] = { tree: body.tree, parents: body.parents, message: body.message }; return json(r, 201, { sha: s }); }
    if (rest === "/git/refs/heads/main" && method === "PATCH") {
      // Another device pushed just before: GitHub refuses the non-fast-forward update.
      if (g.race) { g.race--; const s = g.n(); g.commits[s] = { tree: g.commits[g.refs.main].tree, parents: [g.refs.main], message: "other" }; g.refs.main = s; }
      if (body.force || g.commits[body.sha].parents[0] !== g.refs.main) return json(r, 422, { message: "Update is not a fast forward" });
      g.refs.main = body.sha;
      return json(r, 200, { object: { sha: body.sha } });
    }
    return json(r, 404, { message: "Not Found" });
  });
}
