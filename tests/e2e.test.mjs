// End-to-end tests: real Chromium + mocked API. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startServer, openApp, sendMessage } from "./helpers.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
let browser, server, url;

before(async () => {
  ({ server, url } = await startServer());
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function withApp(opts, fn) {
  const app = await openApp(browser, url, opts);
  try {
    await fn(app);
    assert.deepEqual(app.errors, [], "no page errors");
  } finally {
    await app.ctx.close();
  }
}
const lastSystem = (log) => log.filter((b) => b.stream).at(-1).messages[0].content;

test("send: streaming, markdown, math, code highlight, thinking, auto title", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Xin chào");
  await page.waitForSelector(".katex");
  const content = page.locator(".msg.assistant .content");
  assert.match(await content.innerText(), /Trả lời từ model-a/);
  assert.equal(await page.locator(".thinking").count(), 1);
  assert.equal(await page.locator(".content.cursor").count(), 0, "no streaming cursor left");
  await page.waitForFunction(() => document.querySelector(".conv.active a")?.textContent.includes("Tiêu đề thử nghiệm"));
}));

test("branches: regenerate and edit keep earlier versions", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Câu hỏi 1");
  await page.click(".msg.assistant [title='Tạo lại']");
  await page.waitForSelector(".msg.assistant .branch");
  assert.equal(await page.textContent(".msg.assistant .branch span"), "2/2");
  await page.click(".msg.assistant .branch button[aria-label='Phiên bản trước']");
  assert.equal(await page.textContent(".msg.assistant .branch span"), "1/2");

  await page.click(".msg.user [title='Sửa']");
  await page.fill(".edit-box", "Câu hỏi đã sửa");
  await page.click(".edit-wrap .btn.primary");
  await page.waitForFunction(() => document.querySelector(".msg.user .branch span")?.textContent === "2/2");
  assert.equal(await page.textContent(".msg.user .bubble"), "Câu hỏi đã sửa");
  await page.click(".msg.user .branch button[aria-label='Phiên bản trước']");
  assert.equal(await page.textContent(".msg.user .bubble"), "Câu hỏi 1");
  assert.equal(await page.textContent(".msg.assistant .branch span"), "1/2", "old branch keeps its own replies");
}));

test("continue after finish_reason=length", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "LONG");
  await page.click(".continue");
  await page.waitForFunction(() => document.querySelector(".msg.assistant .content").innerText.includes("Phần một phần hai."));
  assert.equal(await page.locator(".continue").count(), 0);
}));

test("tool calling loop (calculator)", () => withApp({}, async ({ page, log }) => {
  await sendMessage(page, "TOOL tính 6*7");
  await page.waitForFunction(() => document.querySelector(".msg.assistant .content").innerText.includes("Kết quả là 42"));
  assert.equal(await page.locator(".step.done").count(), 1);
  assert.ok(log.some((b) => b.tools?.some((t) => t.function.name === "calculator")));
}));

test("API errors are shown", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "ERR");
  assert.match(await page.textContent(".err"), /boom/);
}));

test("migrates v1 localStorage conversations to IndexedDB", async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("fptchat.settings", JSON.stringify({ apiKey: "sk", model: "model-a" }));
    localStorage.setItem("fptchat.convs", JSON.stringify([{ id: "old1", title: "Cũ", model: "model-a", updated: Date.now(), messages: [{ role: "user", content: "hỏi cũ" }, { role: "assistant", content: "đáp cũ" }] }]));
  });
  const page = await ctx.newPage();
  await page.goto(url + "#old1");
  await page.waitForSelector(".msg.assistant");
  assert.equal(await page.textContent(".msg.user .bubble"), "hỏi cũ");
  assert.equal(await page.evaluate(() => localStorage.getItem("fptchat.convs")), null);
  await page.reload();
  await page.waitForSelector(".msg.assistant");
  assert.match(await page.textContent(".msg.assistant .content"), /đáp cũ/);
  await ctx.close();
});

test("artifacts: mermaid preview panel", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "MERMAID");
  await page.click(".cb-preview");
  await page.waitForSelector("#artifactPanel:not([hidden]) iframe");
  await page.click("#artTabCode");
  assert.match(await page.textContent(".art-code"), /graph TD/);
  await page.click("#artClose");
  assert.equal(await page.locator("#artifactPanel[hidden]").count(), 1);
}));

test("compare two models side by side and pick one", () => withApp({ settings: { compareModel: "model-b" } }, async ({ page }) => {
  await sendMessage(page, "So sánh");
  await page.waitForSelector(".compare .msg:nth-child(2) .content p");
  const heads = await page.locator(".cmp-head").allTextContents();
  assert.deepEqual(heads, ["model-a", "model-b"]);
  await page.locator(".compare .msg").nth(1).getByText("Chọn câu trả lời này").click();
  await page.waitForSelector(".msg.assistant .branch");
  assert.match(await page.textContent(".msg.assistant .content"), /model-b/);
}));

test("projects: instructions and knowledge reach the system prompt", () => withApp({}, async ({ page, log }) => {
  await page.click("text=Dự án mới");
  await page.fill("dialog input.field", "Dự án A");
  await page.fill("dialog textarea", "Luôn trả lời bằng thơ.");
  await page.setInputFiles("dialog input[type=file]", { name: "kienthuc.txt", mimeType: "text/plain", buffer: Buffer.from("Bí mật: 1234") });
  await page.waitForSelector("dialog .file-chip");
  await page.click("dialog button[type=submit]");
  await page.waitForSelector(".proj-head");
  await sendMessage(page, "Chào");
  const sys = lastSystem(log);
  assert.match(sys, /Luôn trả lời bằng thơ/);
  assert.match(sys, /Bí mật: 1234/);
}));

test("memory via /nho and style reach the system prompt", () => withApp({}, async ({ page, log }) => {
  await page.fill("#input", "/nho Tôi tên là Lan");
  await page.click("#sendBtn");
  await page.click("#styleBtn");
  await page.click("dialog .menu-item:has-text('Ngắn gọn')");
  await sendMessage(page, "Chào");
  const sys = lastSystem(log);
  assert.match(sys, /Tôi tên là Lan/);
  assert.match(sys, /ngắn gọn/i);
}));

test("slash menu inserts a saved prompt", () => withApp({}, async ({ page }) => {
  await page.click("#input");
  await page.keyboard.type("/tomt");
  await page.waitForSelector("#slashMenu:not([hidden]) .slash-item");
  await page.keyboard.press("Enter");
  assert.match(await page.inputValue("#input"), /^Tóm tắt nội dung sau/);
}));

test("document attachments are sent as context", () => withApp({}, async ({ page, log }) => {
  await page.setInputFiles("#fileInput", { name: "ghichu.md", mimeType: "text/markdown", buffer: Buffer.from("# Ghi chú\nNội dung đính kèm XYZ") });
  await page.waitForSelector("#attachments .file-chip");
  await sendMessage(page, "Tóm tắt file");
  const user = log.filter((b) => b.stream).at(-1).messages.at(-1).content;
  assert.match(user, /<file name="ghichu.md">[\s\S]*XYZ/);
  assert.equal(await page.locator(".msg.user .file-chip").count(), 1);
}));

test("/anh generates an image", () => withApp({ settings: { imageModel: "flux-image" } }, async ({ page }) => {
  await page.fill("#input", "/anh con mèo");
  await page.click("#sendBtn");
  await page.waitForSelector(".gen-imgs img");
}));

test("scheduler: next-run computation", () => withApp({}, async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { computeNext } = await import("/js/features/scheduler.js");
    const base = new Date(2026, 11, 8, 9, 0).getTime(); // Tue 8 Dec 2026 09:00
    const mk = (schedule, extra = {}) => ({ created: base, schedule, ...extra });
    const fmt = (t) => (t ? new Date(t).toString().slice(0, 21) : null);
    return {
      dailyLater: fmt(computeNext(mk({ type: "daily", time: "10:30" }), base)),
      dailyPassed: fmt(computeNext(mk({ type: "daily", time: "08:00" }), base)),
      weekly: fmt(computeNext(mk({ type: "weekly", time: "08:00", days: [5] }), base)),
      interval: (computeNext(mk({ type: "interval", hours: 2 }), base + 5 * 3600e3) - base) / 3600e3,
      onceDone: computeNext(mk({ type: "once", date: "2026-12-09", time: "08:00" }, { lastRunAt: base }), base),
    };
  });
  assert.equal(r.dailyLater, "Tue Dec 08 2026 10:30");
  assert.equal(r.dailyPassed, "Wed Dec 09 2026 08:00");
  assert.equal(r.weekly, "Fri Dec 11 2026 08:00");
  assert.equal(r.interval, 6);
  assert.equal(r.onceDone, null);
}));

test("scheduler: due task runs and posts into its conversation", () => withApp({}, async ({ page }) => {
  await page.evaluate(async () => {
    const { saveTask, runDue } = await import("/js/features/scheduler.js");
    const t = { id: "t1", name: "Bản tin", prompt: "Tóm tắt tin", enabled: true, created: Date.now(), runs: [], schedule: { type: "interval", hours: 1 } };
    await saveTask(t);
    t.nextRunAt = Date.now() - 1000;
    await runDue();
  });
  await page.waitForSelector(".conv.task");
  assert.match(await page.textContent("#sbBody"), /⏰ Bản tin/);
  await page.click(".conv.task a");
  await page.waitForSelector(".msg.assistant .content p");
  assert.equal(await page.textContent(".msg.user .bubble"), "Tóm tắt tin");
}));

test("mobile layout renders without errors", () => withApp({ device: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }, async ({ page }) => {
  await sendMessage(page, "Xin chào");
  await page.click("#openSidebar");
  await page.waitForSelector("#app.sb-open");
}));

test("PDF attachments are converted to text", () => withApp({}, async ({ page, ctx, log }) => {
  const maker = await ctx.newPage();
  await maker.setContent("<p>Hop dong so PDF-778899</p>");
  const pdf = await maker.pdf();
  await maker.close();
  await page.setInputFiles("#fileInput", { name: "hopdong.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.waitForSelector("#attachments .file-chip", { timeout: 15000 });
  await sendMessage(page, "Đọc file");
  assert.match(log.filter((b) => b.stream).at(-1).messages.at(-1).content, /PDF-778899/);
}));

test("settings: saved API key is shown masked and kept unless replaced", () => withApp({ settings: { apiKey: "sk-abcdef1234567890wxyz" } }, async ({ page }) => {
  await page.click("#openSettings");
  const key = page.locator(".settings input.mono").first();
  assert.equal(await key.inputValue(), "sk-abc••••••••wxyz");
  await page.click(".settings button[type=submit]");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("fptchat.settings")).apiKey), "sk-abcdef1234567890wxyz");
  await page.click("#openSettings");
  await key.click();
  await page.keyboard.type("sk-new-key-0000");
  assert.equal(await key.inputValue(), "sk-new-key-0000");
  await page.click(".settings button[type=submit]");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("fptchat.settings")).apiKey), "sk-new-key-0000");
}));

test("office files: xlsx write/read round trip, docx text, xlsx attachment", () => withApp({}, async ({ page, log }) => {
  const r = await page.evaluate(async () => {
    const { writeXlsx, readXlsx, zip, docxText } = await import("/js/features/sheets.js");
    const blob = writeXlsx([{ name: "Doanh thu", rows: [["Tháng", "Tiền"], ["Một", 1500000], ["Hai", 2500000.5], ["Tổng", "=SUM(B2:B3)"]] }]);
    const sheets = await readXlsx(blob);
    const doc = zip({ "word/document.xml": '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hợp đồng</w:t></w:r></w:p><w:p><w:r><w:t>Điều 1</w:t></w:r></w:p></w:body></w:document>' });
    return { sheets, doc: await docxText(doc), size: blob.size };
  });
  assert.equal(r.sheets[0].name, "Doanh thu");
  assert.deepEqual(r.sheets[0].rows.slice(0, 3), [["Tháng", "Tiền"], ["Một", 1500000], ["Hai", 2500000.5]]);
  assert.equal(r.doc, "Hợp đồng\nĐiều 1");
  // Attach an .xlsx: its cells reach the model as text.
  const bytes = await page.evaluate(async () => {
    const { writeXlsx } = await import("/js/features/sheets.js");
    return [...new Uint8Array(await writeXlsx([{ name: "S", rows: [["Mã", "SL"], ["A01", 7]] }]).arrayBuffer())];
  });
  await page.setInputFiles("#fileInput", { name: "kho.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(bytes) });
  await sendMessage(page, "Đọc file");
  const user = log.filter((b) => b.stream).at(-1).messages.at(-1).content;
  assert.match(user, /A01,7/);
}));

test("workspace chip: menu offers folders where the browser can open them", () => withApp({}, async ({ page }) => {
  await page.click("#wsBtn");
  await page.waitForSelector(".menu-item:has-text('Không dùng workspace')");
  // Chromium has showDirectoryPicker, so adding a folder is offered.
  assert.equal(await page.locator(".menu-item:has-text('Thêm thư mục')").count(), 1);
}));

test("accounting helpers: money in words, VAT, loans, PIT", () => withApp({}, async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { moneyInWords, SKILL_TOOLS: T } = await import("/js/features/skills.js");
    return {
      words: [1500000, 1000000005, 21, 105, 15, 2021000, 0].map((n) => moneyInWords(n)),
      vat: await T.vat_calc.run({ amount: 1100000, rate: 10, mode: "extract" }),
      loan: await T.loan_schedule.run({ principal: 120000000, annual_rate: 0, months: 12 }),
      pit: await T.pit_calc.run({ gross: 30000000, dependents: 1, insurance: 3150000 }),
      dep: await T.depreciation_schedule.run({ cost: 100000000, years: 5 }),
    };
  });
  assert.deepEqual(r.words, [
    "Một triệu năm trăm nghìn đồng", "Một tỷ không trăm lẻ năm đồng", "Hai mươi mốt đồng", "Một trăm lẻ năm đồng",
    "Mười lăm đồng", "Hai triệu không trăm hai mươi mốt nghìn đồng", "Không đồng"]);
  assert.deepEqual([r.vat.gia_chua_thue, r.vat.tien_thue], [1000000, 100000]);
  assert.equal(r.loan.tong_lai, 0);
  assert.equal(r.loan.bang[0].tong_tra, 10000000);
  // 30tr - 3.15tr BH - 15.5tr - 6.2tr = 5.15tr taxable → 5tr×5% + 0.15tr×10% = 265.000
  assert.equal(r.pit.thue_tncn, 265000);
  assert.equal(r.dep.bang[4].gia_tri_con_lai, 0);
}));

test("sandboxed code runner: results, console, timeouts and no network", () => withApp({}, async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { runJs } = await import("/js/features/sandbox.js");
    return {
      ok: await runJs("console.log('hi', {a: 1}); return files['x.csv'].split('\\n').length;", { files: { "x.csv": "a\nb\nc" } }),
      loop: await runJs("while (true) {}", { timeout: 1000 }),
      net: await runJs("await fetch('https://example.com'); return 'leaked';"),
      storage: await runJs("return typeof indexedDB === 'undefined' ? 'none' : (await new Promise((ok) => { const q = indexedDB.open('fptchat'); q.onsuccess = () => ok(q.result.objectStoreNames.length); q.onerror = () => ok('blocked'); }));"),
    };
  });
  assert.equal(r.ok.ok, true, JSON.stringify(r.ok));
  assert.equal(r.ok.result, 3);
  assert.match(r.ok.logs[0], /hi/);
  assert.match(r.loop.error, /Quá thời gian/);
  assert.equal(r.net.ok, false);
  assert.notEqual(r.storage.result, 4, "the sandbox must not see the app's database");
}));

test("skills: accounting skill adds instructions and tools; create_file makes a downloadable xlsx", () => withApp({}, async ({ page, log }) => {
  await page.click("#skillBtn");
  await page.check(".skill-row:has-text('Kế toán') input");
  await page.keyboard.press("Escape");
  assert.match(await page.locator("#skillBtn span").innerText(), /Kế toán/);
  await sendMessage(page, 'CALLTOOL {"name":"create_file","args":{"filename":"luong.xlsx","sheets":[{"name":"Lương","rows":[["Tên","Lương"],["An",15000000]]}]}}');
  await page.waitForSelector(".out-file");
  const body = log.filter((b) => b.stream).at(-1);
  assert.match(body.messages[0].content, /Kỹ năng: Kế toán/);
  const names = body.tools.map((t) => t.function.name);
  for (const n of ["vat_calc", "pit_calc", "money_in_words", "create_file", "run_javascript"]) assert.ok(names.includes(n), n);
  assert.equal(await page.locator(".out-file b").innerText(), "luong.xlsx");
  const sheets = await page.evaluate(async () => {
    const { readXlsx } = await import("/js/features/sheets.js");
    return readXlsx(await (await fetch(document.querySelector(".out-file").href)).blob());
  });
  assert.deepEqual(sheets[0].rows, [["Tên", "Lương"], ["An", 15000000]]);
  // Skills are per conversation: a new chat inherits the choice, but turning it off there leaves the first one alone.
  const firstId = await page.evaluate(async () => (await import("/js/state.js")).state.current.skills);
  assert.deepEqual(firstId, ["accounting"]);
}));

test("MCP over HTTP: connects, lists tools, calls them with the session id", () => withApp({}, async ({ page }) => {
  const calls = [];
  await page.route("https://mcp.test/mcp", async (r) => {
    const msg = JSON.parse(r.request().postData());
    calls.push({ method: msg.method, session: r.request().headers()["mcp-session-id"] });
    if (msg.method === "initialize") return r.fulfill({ headers: { "mcp-session-id": "S1", "access-control-allow-origin": "*", "access-control-expose-headers": "mcp-session-id" }, json: { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } } });
    if (!msg.id) return r.fulfill({ status: 202, headers: { "access-control-allow-origin": "*" }, body: "" });
    if (msg.method === "tools/list") return r.fulfill({ headers: { "access-control-allow-origin": "*", "content-type": "text/event-stream" }, body: `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } })}\n\n` });
    if (msg.method === "tools/call") return r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo: " + msg.params.arguments.text }] } } });
  });
  await page.evaluate(async () => (await import("/js/store.js")).setKV("mcpServers", [{ id: "m1", name: "Test", transport: "http", url: "https://mcp.test/mcp", enabled: true }]));
  await sendMessage(page, 'CALLTOOL {"name":"mcp_test_echo","args":{"text":"xin chào"}}');
  await page.waitForFunction(() => /echo: xin chào/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""));
  assert.deepEqual(calls.map((c) => c.method), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.equal(calls.at(-1).session, "S1");
}));
