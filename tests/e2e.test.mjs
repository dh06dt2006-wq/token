// End-to-end tests: real Chromium + mocked API. Run: node --test tests/
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { startServer, openApp, sendMessage, syncRepo, mockSyncRepo } from "./helpers.mjs";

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

test("popups: menu items, Esc, outside click, rename, stacked sheets; never a modal dialog", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Xin chào");
  await page.waitForFunction(() => document.querySelector(".conv.active a")?.textContent.includes("Tiêu đề thử nghiệm"));
  const open = () => page.locator("dialog[open]").count();
  // Esc and a click outside close a menu
  await page.click("#styleBtn");
  assert.equal(await open(), 1);
  assert.equal(await page.evaluate(() => document.querySelectorAll("dialog:modal").length), 0, "sheets are not modal dialogs");
  await page.keyboard.press("Escape");
  assert.equal(await open(), 0);
  await page.click("#styleBtn");
  await page.mouse.click(5, 5);
  assert.equal(await open(), 0);
  assert.equal(await page.locator(".sheet-backdrop").count(), 0, "backdrop removed");
  // a menu item runs and closes the menu
  await page.click("#styleBtn");
  await page.click("dialog .menu-item:has-text('Ngắn gọn')");
  assert.equal(await open(), 0);
  await page.click("#styleBtn");
  assert.equal(await page.locator("dialog .menu-item.checked").innerText(), "Ngắn gọn");
  await page.click("dialog .sheet-head .icon-btn");
  // message menu → copy as Markdown
  await page.locator(".msg.assistant").last().hover();
  await page.click(".msg.assistant >> nth=-1 >> button[aria-label='Thêm']");
  await page.click("dialog .menu-item:has-text('Sao chép dạng Markdown')");
  assert.equal(await open(), 0);
  // stacked: "regenerate with another model" opens a second sheet that still works
  await page.click(".msg.assistant >> nth=-1 >> button[aria-label='Thêm']");
  await page.click("dialog .menu-item:has-text('Tạo lại với model khác')");
  assert.equal(await open(), 1);
  await page.keyboard.press("Escape");
  assert.equal(await open(), 0);
  // rename through the sidebar menu: Enter saves (form method=dialog) and closes
  await page.click(".conv.active button[aria-label='Tuỳ chọn']");
  await page.click("dialog .menu-item:has-text('Đổi tên')");
  await page.fill("dialog input.field", "Tên mới ABC");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll(".conv a")].some((a) => a.textContent.includes("Tên mới ABC")));
  assert.equal(await open(), 0);
  assert.equal(await page.locator("#app[aria-hidden]").count(), 0);
  // the page is usable afterwards
  await page.click("#newChat");
  await page.fill("#input", "vẫn gõ được");
  assert.equal(await page.inputValue("#input"), "vẫn gõ được");
}));

test("tool round limit: the model is made to answer from what it has instead of stopping", () => withApp({ settings: { toolRounds: 5 } }, async ({ page, log }) => {
  await sendMessage(page, "TOOLLOOP hôm nay ngày gì");
  const msg = page.locator(".msg.assistant").last();
  await msg.locator("text=Tổng hợp: đã gọi 5 lần").waitFor();
  const reqs = log.filter((b) => b.stream && b.messages?.some((m) => typeof m.content === "string" && m.content.includes("TOOLLOOP")));
  assert.equal(reqs.length, 7, "5 tool rounds + the round that hit the limit + the wrap-up");
  assert.equal(reqs.at(-1).tool_choice, "none");
  assert.match(reqs.at(-1).messages.at(-1).content, /hết số lượt công cụ/);
  assert.equal(await msg.locator(".notice").count(), 0);
  assert.equal(await msg.locator("button:has-text('Tiếp tục')").count(), 0);

  // A server that refuses tool_choice: the same request again as plain text without tools.
  await sendMessage(page, "TOOLLOOP NOCHOICE");
  await page.locator(".msg.assistant").nth(1).locator("text=Tổng hợp: đã gọi 5 lần").waitFor();
  const last = log.filter((b) => b.stream).at(-1);
  assert.equal(last.tools, undefined);
  assert.ok(!last.messages.some((m) => m.role === "tool"));
}));

test("iPhone background: an answer iOS finished while Luna was suspended is joined onto the cut-off one", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Xin chào");
  await page.waitForFunction(() => !document.querySelector("#sendBtn").classList.contains("stop"));
  const r = await page.evaluate(async () => {
    const bg = await import("/js/features/background.js");
    const { state } = await import("/js/state.js");
    const join = [
      bg.joinHandoff("Mở đầu. Phần một", "Phần một hai ba", " — hết."), // page had only part of what Swift got
      bg.joinHandoff("Mở đầu.", "", "Tiếp."),
      bg.joinHandoff("abc", "xyz", "!"),
    ];
    const conv = state.current;
    const node = Object.values(conv.nodes).find((n) => n.role === "assistant");
    node.content = "Câu trả lời bị cắt ở giữa";
    node.finish = "interrupted";
    node.notice = "⚠️ Kết nối bị ngắt";
    await bg.applyHandoffs([{ conv: conv.id, node: node.id, partial: "bị cắt ở giữa chừng", rest: " và đây là phần còn lại.", finish: "stop" }]);
    const off = bg.holdAwake(); off(); // a no-op outside the iPhone app
    return { join, content: node.content, finish: node.finish, notice: node.notice ?? null, handoff: node.handoff, awake: bg.keptAwake(), ios: bg.IOS_APP };
  });
  assert.deepEqual(r.join, ["Mở đầu. Phần một hai ba — hết.", "Mở đầu.Tiếp.", "abcxyz!"]);
  assert.equal(r.content, "Câu trả lời bị cắt ở giữa chừng và đây là phần còn lại.");
  assert.equal(r.finish, "stop");
  assert.equal(r.notice, null);
  assert.equal(r.handoff, true);
  assert.equal(r.awake, false);
  assert.equal(r.ios, false);
  await page.locator(".msg.assistant .content", { hasText: "đây là phần còn lại" }).waitFor();
  assert.equal(await page.locator(".msg.assistant .notice").count(), 0);
}));

test("iPhone background: no X-Luna-Turn header leaves the browser (it is only for the native proxy)", () => withApp({}, async ({ page }) => {
  const seen = [];
  page.on("request", (q) => { if (q.url().includes("/chat/completions")) seen.push(q.headers()["x-luna-turn"]); });
  await sendMessage(page, "Xin chào");
  await page.waitForFunction(() => !document.querySelector("#sendBtn").classList.contains("stop"));
  assert.ok(seen.length && seen.every((h) => h === undefined));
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

// ---------------- voice, model policy, usage, research, share, canvas, find, tags ----------------

// Fake speech engine: records utterances and "speaks" instantly.
const FAKE_TTS = () => {
  window.__spoken = [];
  const voices = [
    { name: "Microsoft An - Vietnamese (Vietnam)", lang: "vi-VN", localService: true },
    { name: "Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)", lang: "vi-VN", localService: false },
    { name: "Samantha", lang: "en-US", localService: true },
  ];
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
    speaking: false,
    getVoices: () => voices,
    addEventListener() {},
    cancel() { this.speaking = false; },
    speak(u) { window.__spoken.push({ text: u.text, lang: u.lang, voice: u.voice?.name, rate: u.rate }); setTimeout(() => u.onend?.(), 5); },
  } });
};

test("Vietnamese speech: numbers, money, dates, units read naturally; best vi voice; chunks", () => withApp({ init: FAKE_TTS }, async ({ page }) => {
  const r = await page.evaluate(async () => {
    const vs = await import("/js/features/vi-speech.js");
    const { speak } = await import("/js/features/voice.js");
    await speak("Giá **1.250.000 đ**, giảm 3,5% từ 08/12/2026 lúc 14:30. Gọi 0912345678. " + "Câu dài. ".repeat(60));
    return {
      n: [0, 5, 10, 15, 21, 24, 25, 101, 1000005].map(vs.numberToVi),
      money: vs.normalizeVi("Giá 1.250.000 đ"),
      date: vs.normalizeVi("ngày 08/12/2026 lúc 14:30"),
      pct: vs.normalizeVi("tăng 5-7%, lãi 3,5%"),
      phone: vs.normalizeVi("Gọi 0912345678"),
      abbr: vs.normalizeVi("TP.HCM có 25 km đường"),
      spoken: window.__spoken,
    };
  });
  assert.deepEqual(r.n, ["không", "năm", "mười", "mười lăm", "hai mươi mốt", "hai mươi tư", "hai mươi lăm", "một trăm lẻ một", "một triệu không trăm lẻ năm"]);
  assert.match(r.money, /một triệu hai trăm năm mươi nghìn đồng/);
  assert.match(r.date, /tám tháng mười hai năm hai nghìn không trăm hai mươi sáu/);
  assert.match(r.date, /mười bốn giờ ba mươi/);
  assert.match(r.pct, /năm đến bảy phần trăm/);
  assert.match(r.pct, /ba phẩy năm phần trăm/);
  assert.match(r.phone, /không chín một hai ba bốn năm sáu bảy tám/);
  assert.match(r.abbr, /Thành phố Hồ Chí Minh/);
  assert.match(r.abbr, /ki lô mét/);
  assert.ok(r.spoken.length > 1, "long text is spoken in several chunks");
  assert.ok(r.spoken.every((u) => u.lang === "vi-VN" && u.text.length <= 220));
  assert.equal(r.spoken[0].voice, "Microsoft HoaiMy Online (Natural) - Vietnamese (Vietnam)", "prefers the natural voice");
  assert.doesNotMatch(r.spoken.map((u) => u.text).join(" "), /\*\*|\d/, "no markdown or digits are read out");
}));

test("voice settings: pick a voice and rate, preview speaks with them", () => withApp({ init: FAKE_TTS }, async ({ page }) => {
  await page.click("#openSettings");
  await page.click("text=🔊 Giọng đọc tiếng Việt…");
  const sheet = page.locator("dialog:has(h2:text-is('Giọng đọc'))");
  await sheet.locator("select").selectOption("Microsoft An - Vietnamese (Vietnam)");
  await sheet.locator("input[type=range]").first().fill("1.3");
  await sheet.locator("button:has-text('Nghe thử')").click();
  await page.waitForFunction(() => window.__spoken.length > 0);
  const u = await page.evaluate(() => window.__spoken[0]);
  assert.equal(u.voice, "Microsoft An - Vietnamese (Vietnam)");
  assert.equal(u.rate, 1.3);
}));

test("allowed models: menu, auto-switch, API refusal, admin code", () => withApp({ settings: { allowedModels: ["model-b"] } }, async ({ page, log }) => {
  await page.waitForFunction(() => document.querySelector("#modelName")?.textContent === "model-b");
  await page.click("#modelBtn");
  const opts = await page.locator(".model-opt").allInnerTexts();
  assert.deepEqual(opts.map((t) => t.trim().split("\n")[0]), ["model-b"]);
  assert.equal(await page.locator("dialog input[placeholder^='Hoặc nhập']").count(), 0, "no free-text model when restricted");
  await page.keyboard.press("Escape");
  const refused = await page.evaluate(async () => {
    const { complete } = await import("/js/api.js");
    try { await complete({ model: "model-a", messages: [{ role: "user", content: "x" }], stream: false }); return "sent"; } catch (e) { return e.message; }
  });
  assert.match(refused, /không nằm trong danh sách được phép/);
  assert.ok(!log.some((b) => b.model === "model-a"), "nothing was sent with a disallowed model");
  await sendMessage(page, "Xin chào");
  assert.equal(log.filter((b) => b.stream).at(-1).model, "model-b");

  // Set an admin code: the policy screen then asks for it.
  await page.evaluate(async () => (await import("/js/features/policy.js")).setPin("2468"));
  await page.click("#openSettings");
  await page.click("text=🔒 Model được phép…");
  await page.fill("dialog input[placeholder='Mã quản trị']", "1111");
  await page.click("dialog button:has-text('Mở khoá')");
  await page.waitForSelector("text=Sai mã quản trị");
  await page.fill("dialog input[placeholder='Mã quản trị']", "2468");
  await page.click("dialog button:has-text('Mở khoá')");
  await page.waitForSelector(".model-check-list");
  assert.equal(await page.locator(".model-check-list input:checked").count(), 1);
}));

test("usage: tokens and cost per model, monthly limit blocks sending, CSV", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Xin chào");
  await page.evaluate(async () => {
    const { setKV } = await import("/js/store.js");
    await setKV("pricing", { "model-a": { in: 1000000, out: 2000000 } }); // 1 đ / token in, 2 đ / token out
  });
  const t = await page.evaluate(async () => (await import("/js/features/usage.js")).totals());
  assert.ok(t.models["model-a"].n >= 1);
  assert.equal(t.models["model-a"].out >= 42, true);
  assert.equal(Math.round(t.models["model-a"].cost), t.models["model-a"].in + 2 * t.models["model-a"].out);
  const csv = await page.evaluate(async () => (await import("/js/features/usage.js")).csv());
  assert.match(csv, /^ngay,model,luot,token_vao,token_ra,chi_phi_vnd\n\d{4}-\d\d-\d\d,"model-a",/);

  await page.click("#openSettings");
  await page.click("text=📊 Thống kê & hạn mức…");
  await page.waitForSelector(".uc-col");
  assert.equal(await page.locator(".uc-col").count(), 30);
  assert.equal(await page.locator(".usage-table tbody tr").count() >= 1, true);
  await page.fill(".usage input[placeholder='Không giới hạn']", "10");
  await page.check(".usage label.check input");
  await page.click("button:has-text('Lưu hạn mức')");
  await page.waitForSelector(".quota.over");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.fill("#input", "Lần nữa");
  await page.click("#sendBtn");
  await page.waitForSelector(".msg.assistant .err:has-text('hạn mức')");
}));

test("deep research: plans queries, searches, second round, cited report with sources", () => withApp({ settings: { tavilyKey: "tvly-test" } }, async ({ page, log }) => {
  await page.click("#researchBtn");
  assert.equal(await page.getAttribute("#researchBtn", "aria-pressed"), "true");
  await sendMessage(page, "Thị trường xe điện Việt Nam");
  await page.waitForSelector(".msg.assistant .sources a");
  const searched = log.filter((x) => x.tavily).map((x) => x.tavily);
  assert.deepEqual(searched, ["xe điện Việt Nam 2026", "EV battery prices", "trạm sạc xe điện"]);
  const steps = await page.locator(".msg.assistant .step summary span").allInnerTexts();
  assert.ok(steps.some((s) => s.startsWith("Lập kế hoạch")) && steps.some((s) => s.startsWith("Viết báo cáo")), steps.join("|"));
  assert.equal(await page.locator(".msg.assistant .sources a").count(), 3);
  assert.match(await page.locator(".msg.assistant .content").innerText(), /Thị trường xe điện tăng nhanh/);
  const report = log.filter((b) => b.stream).at(-1);
  assert.match(report.messages.at(-1).content, /\[3\] Kết quả cho trạm sạc xe điện/);
}));

test("deep research: /nghiencuu without a Tavily key explains what is needed", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "/nghiencuu giá vàng");
  await page.waitForSelector(".msg.assistant .err:has-text('Tavily')");
}));

test("voice conversation: listens, sends, reads the answer aloud, listens again", () => withApp({ init: () => {
  window.__spoken = [];
  window.__recs = 0;
  window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
    speaking: false, getVoices: () => [{ name: "Linh", lang: "vi-VN", localService: true }], addEventListener() {}, cancel() {},
    speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend?.(), 5); },
  } });
  window.SpeechRecognition = class {
    start() {
      const n = ++window.__recs;
      if (n === 1) setTimeout(() => { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "Thủ đô Việt Nam là gì" }], { isFinal: true })] }); }, 50);
    }
    stop() { setTimeout(() => this.onend?.(), 5); }
  };
} }, async ({ page, log }) => {
  await page.waitForSelector("#voiceChatBtn:not([hidden])");
  await page.click("#voiceChatBtn");
  await page.waitForSelector(".vc-overlay");
  await page.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 10000 });
  const sent = log.filter((b) => b.stream).at(-1);
  assert.equal(sent.messages.at(-1).content, "Thủ đô Việt Nam là gì");
  assert.match(sent.messages[0].content, /trò chuyện bằng giọng nói/);
  assert.match((await page.evaluate(() => window.__spoken)).join(" "), /Trả lời từ model/);
  await page.waitForFunction(() => window.__recs >= 2, null, { timeout: 5000 }); // back to listening
  await page.click(".vc-overlay button:has-text('Kết thúc')");
  assert.equal(await page.locator(".vc-overlay").count(), 0);
  assert.equal(await page.locator(".msg.user").count(), 1, "the voice turn stays in the conversation");
  await sendMessage(page, "Tiếp");
  await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .content").length === 2 && !document.querySelector("#sendBtn").classList.contains("stop"));
  const after = log.filter((b) => b.stream).at(-1);
  assert.equal(after.messages.at(-1).content, "Tiếp");
  assert.doesNotMatch(after.messages[0].content, /trò chuyện bằng giọng nói/);
}));

test("share: self-contained HTML without scripts; thinking only when asked", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "<img src=x onerror=alert(1)> Xin chào");
  const r = await page.evaluate(async () => {
    const { conversationHtml, conversationText } = await import("/js/features/share.js");
    const { state } = await import("/js/state.js");
    return { plain: conversationHtml(state.current), think: conversationHtml(state.current, { thinking: true }), text: conversationText(state.current) };
  });
  assert.doesNotMatch(r.plain, /<script/i);
  assert.doesNotMatch(r.plain, /<img src=x/);
  assert.match(r.plain, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(r.plain, /<strong>model-a<\/strong>/);
  assert.match(r.plain, /Content-Security-Policy" content="default-src 'none'/);
  assert.doesNotMatch(r.plain, /suy nghĩ<\/pre>/);
  assert.match(r.think, /suy nghĩ<\/pre>/);
  assert.doesNotMatch(r.plain, /<button/);
  assert.match(r.text, /^Bạn: /);
  // Through the UI
  await page.click(".conv.active .icon-btn");
  await page.click(".menu-item:has-text('Chia sẻ')");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("dialog button:has-text('Tải trang HTML')")]);
  const file = await (await import("node:fs/promises")).readFile(await dl.path(), "utf8");
  assert.match(file, /^<!DOCTYPE html>/);
  assert.doesNotMatch(file, /<script|<img src=x/i);
  // (headless Chromium names non-ASCII blob downloads "download", so the name is checked directly)
  const name = await page.evaluate(async () => (await import("/js/features/share.js")).safeName('<img src=x onerror="alert(1)"> Báo cáo: Q4/2026?'));
  assert.equal(name, "img src x onerror alert(1) Báo cáo Q4 2026");
}));

test("canvas: open an answer, rewrite the selection, versions restore", () => withApp({}, async ({ page, log }) => {
  await sendMessage(page, "Viết đoạn văn");
  await page.locator(".msg.assistant .actions button[aria-label='Thêm']").last().click();
  await page.click(".menu-item:has-text('Mở trong Canvas')");
  const ta = page.locator("#canvasPanel textarea");
  await ta.waitFor();
  assert.match(await ta.inputValue(), /Trả lời từ \*\*model-a\*\*/);
  // select "Trả lời" and ask to rewrite only that
  await ta.evaluate((t) => { t.focus(); t.setSelectionRange(0, 7); });
  await page.fill("#canvasPanel .canvas-ask input", "viết hoa");
  await page.click("#canvasPanel .canvas-ask button");
  await page.waitForFunction(() => document.querySelector("#canvasPanel textarea").value.startsWith("ĐOẠN ĐÃ SỬA từ"));
  const req = log.filter((b) => !b.stream).at(-1);
  assert.match(req.messages[1].content, /Đoạn cần sửa:\n"""\nTrả lời\n"""/);
  await ta.evaluate((t) => t.setSelectionRange(0, 0)); // no selection: quick actions apply to the whole text
  await page.click("#canvasPanel .canvas-quick button:has-text('Ngắn hơn')");
  await page.waitForFunction(() => document.querySelector("#canvasPanel textarea").value === "ĐOẠN ĐÃ SỬA");
  // stored on the conversation
  const cv = await page.evaluate(async () => (await import("/js/state.js")).state.current.canvas);
  assert.equal(cv.content, "ĐOẠN ĐÃ SỬA");
  assert.equal(cv.versions.length, 2, "snapshots before each change");
  await page.selectOption("#canvasPanel select", "0");
  assert.match(await ta.inputValue(), /^Trả lời từ/);
}));

test("find in conversation: Ctrl+F highlights (accent-insensitive) and steps through", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Một");
  await sendMessage(page, "Hai");
  await page.keyboard.press("Control+f");
  await page.fill(".find-bar input", "tra loi");
  await page.waitForFunction(() => document.querySelectorAll("mark.find-hit").length === 2);
  assert.equal(await page.locator(".find-count").innerText(), "1/2");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".find-count").innerText(), "2/2");
  assert.equal(await page.locator("mark.find-hit.cur").innerText(), "Trả lời");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("mark.find-hit").count(), 0);
  assert.match(await page.locator(".msg.assistant .content").first().innerText(), /Trả lời từ model-a/, "text restored intact");
}));

test("tags: label conversations, filter by chip and by #tag search", () => withApp({}, async ({ page }) => {
  await sendMessage(page, "Một");
  await page.click(".conv.active .icon-btn");
  await page.click(".menu-item:has-text('Gắn nhãn')");
  await page.fill("dialog input", "Công việc, #kế toán");
  await page.click("dialog button:has-text('Lưu')");
  await page.waitForSelector(".conv .tag:has-text('#công-việc')");
  await page.click("#newChat");
  await sendMessage(page, "Hai");
  await page.waitForFunction(() => document.querySelectorAll(".conv").length >= 2);
  await page.click(".tag-bar button:has-text('#kế-toán')");
  assert.equal(await page.inputValue("#search"), "#kế-toán");
  assert.equal(await page.locator("#sbBody .conv").count(), 1);
  await page.fill("#search", "#không-có");
  await page.waitForSelector("text=Không tìm thấy.");
}));

test("sources: add an OpenAI-compatible source and Claude, models grouped, chats routed with the right keys", () => withApp({}, async ({ page, log }) => {
  await page.click("#openSettings");
  await page.click("text=🌐 Nguồn AI khác (0)…");
  const addSource = async (preset, baseUrl, key) => {
    await page.click("button:has-text('+ Thêm nguồn')");
    const form = page.locator("dialog:has(h2:text-is('Thêm nguồn AI'))");
    await form.locator("select").selectOption(preset);
    if (baseUrl) await form.locator("input[type=url]").fill(baseUrl);
    await form.locator("input[placeholder='API key']").fill(key);
    await form.locator("button:has-text('Kiểm tra')").click();
    await form.locator("text=✅ Kết nối được").waitFor();
    await form.locator("button:has-text('Thêm nguồn')").click();
  };
  await addSource("custom", "https://llm.example.test/v1", "sk-two");
  await addSource("anthropic", "", "sk-ant");
  await page.waitForFunction(() => document.querySelectorAll(".source-list .list-row").length === 3);
  for (let i = 0; i < 50 && !(await page.evaluate(async () => (await import("/js/state.js")).state.models.some((m) => m.endsWith(":claude-test-1")))); i++) await page.waitForTimeout(100);
  const st = await page.evaluate(async () => { const { settings, state } = await import("/js/state.js"); return { providers: settings.providers, keys: settings.providerKeys, models: state.models }; });
  assert.equal(st.providers.length, 2);
  assert.deepEqual(st.providers.map((p) => p.kind), ["openai", "anthropic"]);
  const [two, claude] = st.providers;
  assert.equal(st.keys[two.id], "sk-two");
  assert.ok(st.models.includes(`${two.id}:other-2`), "'models/' prefix stripped, source-prefixed key");
  assert.ok(st.models.includes(`${claude.id}:claude-test-1`), JSON.stringify(st.models));
  assert.ok(st.models.includes("model-a"), "main source still listed");
  assert.equal(log.find((x) => x.claude === "models").key, "sk-ant");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // model sheet: grouped by source
  await page.click("#modelBtn");
  const groups = await page.locator(".model-group").allTextContents();
  assert.deepEqual(groups, ["FPT AI Marketplace", "llm.example.test", "Anthropic Claude"]);
  await page.click(".model-opt:text-is('other-2')");
  await sendMessage(page, "Chào nguồn hai");
  await page.locator(".msg.assistant .content", { hasText: "Nguồn hai trả lời (other-2)" }).waitFor();
  await page.waitForFunction(() => !document.querySelector("#sendBtn").classList.contains("stop"));
  const chat2 = log.find((x) => x.second === "chat");
  assert.equal(chat2.auth, "Bearer sk-two");
  assert.equal(chat2.body.model, "other-2", "the source prefix is not sent to the API");
  assert.match(await page.locator(".msg.assistant .content").last().innerText(), /Nguồn hai trả lời \(other-2\)/);
  assert.match(await page.locator(".msg.assistant .meta").last().innerText(), /other-2 · llm\.example\.test/);

  // Claude: Messages API, tool use round trip
  await page.click("#newChat");
  await page.click("#modelBtn");
  await page.click(".model-opt:text-is('claude-test-1')");
  await sendMessage(page, "CALC 6*7");
  await page.waitForFunction(() => /Kết quả Claude/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""), null, { timeout: 10000 });
  const calls = log.filter((x) => x.claude === "messages" && x.body.stream);
  assert.ok(calls.length >= 2, "tool_use then a follow-up turn");
  const first = calls[0];
  assert.equal(first.key, "sk-ant");
  assert.equal(first.version, "2023-06-01");
  assert.equal(first.body.model, "claude-test-1");
  assert.equal(typeof first.body.system, "string", "system prompt moved to the system field");
  assert.ok(first.body.messages.every((m) => m.role !== "system"));
  assert.ok(first.body.max_tokens > 0);
  const follow = calls.at(-1).body.messages;
  const asst = follow.find((m) => m.role === "assistant");
  assert.ok(asst.content.some((b) => b.type === "tool_use" && b.name === "calculator" && b.input.expression === "6*7"));
  const res = follow.at(-1);
  assert.equal(res.role, "user");
  assert.ok(res.content.some((b) => b.type === "tool_result" && b.tool_use_id === "toolu_1"));
  assert.match(await page.locator(".msg.assistant .content").last().innerText(), /42/);
}));

test("network failure: a clear message instead of a bare 'Load failed'", () => withApp({ settings: { baseUrl: "https://down.example.test/v1", model: "x" } }, async ({ page }) => {
  await page.fill("#input", "Xin chào");
  await page.click("#sendBtn");
  const err = page.locator(".msg.assistant .err");
  await err.waitFor();
  const t = await err.innerText();
  assert.match(t, /Trình duyệt không gọi được down\.example\.test/);
  assert.match(t, /CORS/);
  assert.match(t, /app Luna/);
}));

test("cut-off answers say so and can be continued; empty endings are explained", () => withApp({}, async ({ page, log }) => {
  await sendMessage(page, "CUT câu hỏi dài");
  const last = page.locator(".msg.assistant").last();
  await last.locator(".notice").waitFor();
  assert.match(await last.locator(".notice").innerText(), /Kết nối bị ngắt trước khi trả lời xong \(model vẫn đang suy nghĩ\)/);
  assert.match(await last.locator(".thinking").innerText(), /Đã suy nghĩ/, "kept what arrived");
  await last.locator("button:has-text('Tiếp tục ▸')").click();
  await page.waitForFunction(() => /và phần còn lại/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""));
  assert.equal(await last.locator(".notice").count(), 0, "notice gone after continuing");
  assert.equal(await last.locator(".thinking").count(), 1, "the continuation is the answer, not more thinking");

  await page.click("#newChat");
  await sendMessage(page, "THINKONLY");
  await page.locator(".msg.assistant .notice").waitFor();
  assert.match(await page.locator(".msg.assistant .notice").innerText(), /hết giới hạn token cho phần suy nghĩ/);
  assert.equal(await page.locator(".msg.assistant button:has-text('Tiếp tục ▸')").count(), 1);

  await page.click("#newChat");
  await sendMessage(page, "FILTER");
  await page.locator(".msg.assistant .notice").waitFor();
  assert.match(await page.locator(".msg.assistant .notice").innerText(), /bộ lọc nội dung/);
  assert.ok(log.length > 0);
}));

test("a stream that breaks mid-way reports a dropped connection, not a bare 'Load failed'", () => withApp({}, async ({ page }) => {
  const msg = await page.evaluate(async () => {
    const { complete } = await import("/js/api.js");
    const real = window.fetch;
    window.fetch = async () => {
      let n = 0;
      const body = new ReadableStream({ pull(c) { if (n++ === 0) c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Xin"}}]}\n\n')); else c.error(new TypeError("Load failed")); } });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
    try { await complete({ model: "model-a", messages: [{ role: "user", content: "x" }] }); return "no error"; } catch (e) { return e.message; } finally { window.fetch = real; }
  });
  assert.match(msg, /Mất kết nối giữa chừng với FPT AI Marketplace \(Load failed\)/);
}));

test("Claude: a stream cut during a tool call runs no tool and says so", () => withApp({}, async ({ page, log }) => {
  await page.evaluate(async () => {
    const { settings, saveSettings } = await import("/js/state.js");
    settings.providers = [{ id: "p_cl1", name: "Anthropic Claude", preset: "anthropic", baseUrl: "https://api.anthropic.com/v1", kind: "anthropic", enabled: true }];
    settings.providerKeys = { p_cl1: "sk-ant" };
    settings.model = "p_cl1:claude-test-1";
    saveSettings();
  });
  await sendMessage(page, "CUT tính 6*7");
  await page.locator(".msg.assistant .notice").waitFor();
  assert.match(await page.locator(".msg.assistant .notice").innerText(), /Kết nối bị ngắt/);
  assert.equal(await page.locator(".msg.assistant .step").count(), 0, "the half-written tool call did not run");
  assert.equal(log.filter((x) => x.claude === "messages" && x.body.stream).length, 1, "no follow-up turn");
}));

test("Claude: at the tool round limit tool_choice none makes it answer", () => withApp({ settings: { toolRounds: 5 } }, async ({ page, log }) => {
  await page.evaluate(async () => {
    const { settings, saveSettings } = await import("/js/state.js");
    settings.providers = [{ id: "p_cl1", name: "Anthropic Claude", preset: "anthropic", baseUrl: "https://api.anthropic.com/v1", kind: "anthropic", enabled: true }];
    settings.providerKeys = { p_cl1: "sk-ant" };
    settings.model = "p_cl1:claude-test-1";
    saveSettings();
  });
  await sendMessage(page, "TOOLLOOP");
  await page.locator(".msg.assistant").last().locator("text=Tổng hợp Claude: đã gọi 5 lần").waitFor();
  const reqs = log.filter((x) => x.claude === "messages" && x.body.stream);
  assert.equal(reqs.length, 7);
  assert.deepEqual(reqs.at(-1).body.tool_choice, { type: "none" });
  assert.ok(reqs.at(-1).body.tools?.length, "tools still sent: the history has tool_use blocks");
}));

test("subagents: run in parallel with their own tools, failures reported, main model sums up", () => withApp({}, async ({ page, log }) => {
  await sendMessage(page, "SUBAGENTS FAIL nghiên cứu ba việc");
  await page.waitForFunction(() => /Tổng hợp:/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""), null, { timeout: 15000 });
  const subs = log.filter((x) => x.sub);
  assert.equal(subs.length, 4, "A, B (twice: tool call + answer), C");
  const firstRound = subs.filter((x) => !x.sub.includes("Đã tính")).sort((a, b) => a.start - b.start).slice(0, 3);
  assert.ok(firstRound[1].start < firstRound[0].end && firstRound[2].start < firstRound[0].end, "the three subagents overlap in time");
  // subagents get tools, but not nesting / scheduling / memory
  for (const s of subs) {
    assert.ok(s.tools.includes("calculator"));
    assert.ok(!s.tools.some((t) => ["run_subagents", "schedule_task", "save_memory"].includes(t)), "no nested subagents: " + s.tools);
  }
  // what the main model got back
  const main = log.filter((b) => b.messages && b.stream && b.messages.some((m) => m.role === "tool")).at(-1);
  const result = JSON.parse(main.messages.find((m) => m.role === "tool").content);
  assert.deepEqual(result.results.map((r) => [r.title, r.ok]), [["Việc A", true], ["Việc B", true], ["Việc C", false]]);
  assert.match(result.results[1].answer, /Đã tính: 42/);
  assert.match(result.results[2].error, /subagent boom/);
  assert.deepEqual(result.results[1].tools_used, ["calculator"]);
  // UI
  const step = page.locator(".msg.assistant .agents-step").last();
  assert.match(await step.locator("summary").innerText(), /Subagent song song · 3\/3 xong/);
  assert.equal(await step.locator(".agent-row.done").count(), 2);
  assert.equal(await step.locator(".agent-row.error").count(), 1);
}));

test("subagents: the parallel limit and the on/off switch are respected", () => withApp({ settings: { subagentMax: 1 } }, async ({ page, log }) => {
  await sendMessage(page, "SUBAGENTS tuần tự");
  await page.waitForFunction(() => /Tổng hợp:/.test(document.querySelector(".msg.assistant:last-child .content")?.innerText || ""), null, { timeout: 15000 });
  const subs = log.filter((x) => x.sub).sort((a, b) => a.start - b.start);
  for (let i = 1; i < subs.length; i++) assert.ok(subs[i].start >= subs[i - 1].end, "one at a time");
  await page.evaluate(async () => { const { settings, saveSettings } = await import("/js/state.js"); settings.subagentsOn = false; saveSettings(); });
  await page.click("#newChat");
  await sendMessage(page, "Xin chào");
  const last = log.filter((b) => b.stream && b.messages).at(-1);
  assert.ok(!(last.tools || []).some((t) => t.function.name === "run_subagents"));
}));

test("subagents: Stop cancels every running subagent", () => withApp({}, async ({ page, log }) => {
  await page.fill("#input", "SUBAGENTS dừng giữa chừng");
  await page.click("#sendBtn");
  await page.waitForSelector(".agent-row.running");
  await page.click("#sendBtn"); // Stop
  await page.waitForFunction(() => !document.querySelector("#sendBtn").classList.contains("stop"));
  await page.waitForTimeout(600);
  assert.ok(!log.some((b) => b.stream && b.messages?.some((m) => m.role === "tool" && m.content.includes("results"))), "the main model was not asked to sum up");
  assert.match(await page.locator(".msg.assistant").last().innerText(), /Đã dừng/);
}));

test("guard: parallel subagents ask one question at a time and say who is asking", () => withApp({}, async ({ page }) => {
  await page.evaluate(async () => {
    const { approveTool } = await import("/js/features/guard.js");
    const conv = { id: "c-guard", workspaceId: "w1", nodes: {} };
    const tool = { label: "Tìm kiếm web" };
    window.__answers = Promise.all([
      approveTool("web_search", tool, { query: "một" }, conv, "Việc A"),
      approveTool("web_search", tool, { query: "hai" }, conv, "Việc B"),
    ]);
  });
  const sheet = page.locator("dialog.guard-sheet[open]");
  await sheet.waitFor();
  assert.equal(await sheet.count(), 1, "only one question on screen");
  assert.match(await sheet.innerText(), /Subagent “Việc A”/);
  await sheet.locator("button:has-text('Từ chối')").click();
  await page.waitForFunction(() => /Việc B/.test(document.querySelector("dialog.guard-sheet[open]")?.innerText || ""));
  assert.equal(await page.locator("dialog.guard-sheet[open]").count(), 1);
  await page.locator("dialog.guard-sheet[open] button:has-text('Cho phép lần này')").click();
  assert.deepEqual(await page.evaluate(() => window.__answers), [false, true]);
}));

test("GitHub workspace: connect a repo, each turn with changes is one commit on the conversation's luna/ branch", () => withApp({ settings: { githubToken: "ghp_test" } }, async ({ page, log }) => {
  const g = log.gh;
  const mainHead = g.refs["heads/main"];
  const confirms = [];
  page.on("dialog", (d) => { confirms.push(d.message()); d.accept(); });
  await page.evaluate(() => { window.open = (u) => { window.__opened = u; }; });
  const turn = async (text) => {
    const before = await page.locator(".msg.assistant").count();
    await page.fill("#input", text);
    await page.click("#sendBtn");
    // Done = a new answer whose action row (shown once it has finished) is there, and not sending.
    await page.waitForFunction((n) => {
      const all = document.querySelectorAll(".msg.assistant");
      return all.length > n && all[all.length - 1].querySelector("button[aria-label='Thêm']") && !document.querySelector("#sendBtn").classList.contains("stop");
    }, before, { timeout: 10000 });
    return page.locator(".msg.assistant").last();
  };
  const call = (name, args) => `CALLTOOL ${JSON.stringify({ name, args })}`;
  const lunaRef = () => Object.keys(g.refs).find((k) => k.startsWith("heads/luna/"));

  // Connect the repo from the workspace menu.
  await page.click("#wsBtn");
  await page.click(".menu-item:has-text('Kết nối repo GitHub')");
  const form = page.locator("dialog:has(h2:text-is('Kết nối repo GitHub'))");
  await form.locator("input").fill("https://github.com/acme/demo");
  await form.locator("button:has-text('Kiểm tra')").click();
  await form.locator("text=token được ghi").waitFor();
  assert.deepEqual(await form.locator("select option").allInnerTexts(), ["main (mặc định)", "dev"]);
  await form.locator("button:has-text('Kết nối')").click();
  await page.waitForFunction(() => document.querySelector("#wsBtn span").textContent === "acme/demo");

  // Turn 1: edit a file → branch luna/… from main, one commit, main untouched.
  let msg = await turn(call("ws_edit_file", { path: "src/app.js", old_text: "TODO: fix", new_text: "DONE" }));
  await msg.locator(".commit-line").waitFor();
  assert.match(confirms[0], /muốn sửa file trong workspace “acme\/demo” \(sẽ được commit lên nhánh luna\/… mới\)/);
  const branch = lunaRef();
  assert.ok(branch, "branch created");
  const c1 = g.refs[branch];
  assert.deepEqual(g.commits[c1].parents, [mainHead]);
  assert.equal(g.text(c1, "src/app.js"), "console.log(1);\n// DONE this\n");
  assert.equal(g.text(c1, "README.md"), "# Demo\n", "other files kept");
  assert.match(g.commits[c1].message, /^Luna: CALLTOOL/);
  assert.match(g.commits[c1].message, /- src\/app\.js/);
  assert.equal(g.refs["heads/main"], mainHead, "main untouched");
  assert.match((await msg.locator(".commit-line").textContent()).replace(/\s+/g, " "), new RegExp(`Đã commit 1 file lên ${branch.slice(6)} · ${c1.slice(0, 7)}`));
  assert.equal(await msg.locator(".commit-line a").getAttribute("href"), `https://github.com/acme/demo/commit/${c1}`);
  assert.ok(g.calls.every((c) => c.auth === "Bearer ghp_test" && c.version === "2022-11-28"));

  // Turn 2: reading sees the branch; no change → no commit.
  msg = await turn(call("ws_read_file", { path: "src/app.js" }));
  // The finished answer can be re-rendered once more (after-turn work): wait for its text.
  await page.waitForFunction(() => /DONE this/.test([...document.querySelectorAll(".msg.assistant")].at(-1)?.textContent || ""), null, { timeout: 10000 });
  assert.equal(await msg.locator(".commit-line").count(), 0);
  assert.equal(g.refs[branch], c1);

  // Turn 3: a new file → second commit on top of the first.
  msg = await turn(call("ws_write_file", { path: "docs/new.md", content: "Mới" }));
  await msg.locator(".commit-line").waitFor();
  const c2 = g.refs[branch];
  assert.deepEqual(g.commits[c2].parents, [c1]);
  assert.equal(g.text(c2, "docs/new.md"), "Mới");
  msg = await turn(call("ws_list_files", { path: ".", recursive: true }));
  await page.waitForFunction(() => /docs\/new\.md/.test([...document.querySelectorAll(".msg.assistant")].at(-1)?.textContent || ""), null, { timeout: 10000 });

  // Commit refused → explained, changes kept, retried from the workspace menu.
  g.failCommit = 1;
  msg = await turn(call("ws_write_file", { path: "a.txt", content: "A" }));
  await msg.locator(".notice").waitFor();
  assert.match(await msg.locator(".notice").innerText(), /Chưa commit được lên GitHub: Token không có quyền/);
  assert.equal(g.refs[branch], c2);
  await page.click("#wsBtn");
  await page.click(".menu-item:has-text('Commit thay đổi đang chờ (1)')");
  for (let i = 0; i < 50 && g.refs[branch] === c2; i++) await page.waitForTimeout(100);
  const c3 = g.refs[branch];
  assert.notEqual(c3, c2);
  assert.equal(g.text(c3, "a.txt"), "A");
  assert.deepEqual(await page.evaluate(async () => (await import("/js/state.js")).state.current.ghPending), {});

  // Someone else pushed to the branch (another file): the next commit goes on top of theirs.
  const ext = (() => { const entries = g.trees[g.commits[c3].tree].map((e) => (e.path === "README.md" ? { ...e, sha: (() => { const s = "f".repeat(40); g.blobs[s] = Buffer.from("# Đổi từ ngoài\n").toString("base64"); return s; })() } : e)); const t = "e".repeat(40); g.trees[t] = entries; const c = "d".repeat(40); g.commits[c] = { tree: t, parents: [c3], message: "external" }; return c; })();
  g.refs[branch] = ext;
  msg = await turn(call("ws_write_file", { path: "b.txt", content: "B" }));
  await msg.locator(".commit-line").waitFor();
  const c4 = g.refs[branch];
  assert.deepEqual(g.commits[c4].parents, [ext]);
  assert.equal(g.text(c4, "README.md"), "# Đổi từ ngoài\n", "their change kept");
  assert.equal(g.text(c4, "b.txt"), "B");

  // Pull request from the conversation's branch into main.
  await page.click("#wsBtn");
  await page.click(".menu-item:has-text('Tạo Pull Request')");
  for (let i = 0; i < 50 && !g.pulls.length; i++) await page.waitForTimeout(100);
  assert.deepEqual([g.pulls[0].head, g.pulls[0].base], [branch.slice(6), "main"]);
  await page.waitForFunction(() => window.__opened === "https://github.com/acme/demo/pull/1");
}));

// ---------------- sync between devices ----------------

const convsOf = (page) => page.evaluate(async () => (await import("./js/store.js")).data.convs.map((c) => ({ id: c.id, texts: Object.values(c.nodes).map((n) => n.content).join(" | "), n: Object.keys(c.nodes).length })));
const syncFrom = (page) => page.evaluate(async () => (await import("./js/features/sync.js")).syncNow({ quiet: false }));
async function enableSync(page, pass) {
  await page.click("#openSettings");
  await page.getByRole("button", { name: /Đồng bộ iPhone ↔ Mac/ }).click();
  await page.fill('input[placeholder="ten-ban/luna-sync"]', "acme/luna-sync");
  await page.fill('input[placeholder^="Mật khẩu đồng bộ"]', pass);
  await page.getByRole("button", { name: /Bật đồng bộ|Lưu & đồng bộ/ }).click();
  const out = page.locator('.sheet p[role="status"]').last();
  await page.waitForFunction((o) => /✅|⚠️/.test(o.textContent), await out.elementHandle(), { timeout: 20000 });
  const text = await out.textContent();
  await page.keyboard.press("Escape"); // the sync sheet
  await page.keyboard.press("Escape"); // Settings
  await page.waitForFunction(() => !document.querySelector(".sheet-backdrop"));
  return text;
}

test("sync: two devices share conversations through an encrypted private repo", async () => {
  const g = syncRepo();
  const A = await openApp(browser, url, { settings: { githubToken: "ghp_test", apiKey: "sk-device-a" } });
  const B = await openApp(browser, url, { settings: { githubToken: "ghp_test", apiKey: "sk-device-b", temperature: 0.2 } });
  try {
    await mockSyncRepo(A.page, g);
    await mockSyncRepo(B.page, g);
    await sendMessage(A.page, "Xin chào từ máy A");
    assert.match(await enableSync(A.page, "mat-khau-dong-bo"), /✅ Đã đồng bộ/);
    // Only ciphertext in the repo: no message text, no API key.
    const files = g.read();
    assert.ok(files["v1/meta.json"] && files["v1/index.bin"]);
    assert.ok(Object.keys(files).filter((f) => f.startsWith("v1/d/")).length >= 2);
    for (const [f, bytes] of Object.entries(files)) {
      const s = bytes.toString("latin1");
      assert.doesNotMatch(s, /Xin chào|máy A|sk-device|ghp_test|mat-khau/, f);
    }

    // B with the wrong password: refused, nothing changes.
    assert.match(await enableSync(B.page, "sai-mat-khau-roi"), /Sai mật khẩu đồng bộ/);
    assert.match(await enableSync(B.page, "mat-khau-dong-bo"), /✅ Đã đồng bộ: nhận [1-9]/);
    assert.match((await convsOf(B.page)).map((c) => c.texts).join(), /Xin chào từ máy A/);
    await B.page.waitForFunction(() => /Xin chào|Tiêu đề/.test(document.querySelector("#sbBody").textContent));
    // Keys stay per device unless asked; shared settings follow the first device.
    const bs = await B.page.evaluate(async () => { const { settings } = await import("./js/state.js"); return { apiKey: settings.apiKey, temperature: settings.temperature }; });
    assert.equal(bs.apiKey, "sk-device-b");
    assert.notEqual(bs.temperature, 0.2);

    // B starts its own conversation; A gets it.
    await B.page.click("#newChat");
    await sendMessage(B.page, "Câu hỏi từ máy B");
    await syncFrom(B.page);
    await syncFrom(A.page);
    assert.match((await convsOf(A.page)).map((c) => c.texts).join(), /Câu hỏi từ máy B/);

    // Both answer in the same conversation before syncing: both answers are kept (two branches).
    const first = (await convsOf(A.page)).find((c) => /máy A/.test(c.texts)).id;
    for (const [P, text] of [[A.page, "Tiếp tục ở A"], [B.page, "Tiếp tục ở B"]]) {
      await P.evaluate(async (id) => (await import("./js/chat.js")).openConv(id), first);
      await sendMessage(P, text);
      await P.waitForFunction((t) => [...document.querySelectorAll(".msg.user")].some((m) => m.textContent.includes(t)), text);
    }
    g.race = 1; // and another device pushes in the middle of A's sync
    await syncFrom(A.page);
    await syncFrom(B.page);
    await syncFrom(A.page);
    const a1 = (await convsOf(A.page)).find((c) => c.id === first), b1 = (await convsOf(B.page)).find((c) => c.id === first);
    assert.ok(/Tiếp tục ở A/.test(a1.texts) && /Tiếp tục ở B/.test(a1.texts), a1.texts);
    assert.equal(a1.n, b1.n);

    // Deleting on one device deletes on the other.
    const second = (await convsOf(A.page)).find((c) => /máy B/.test(c.texts)).id;
    await A.page.evaluate(async (id) => (await import("./js/store.js")).remove("convs", id), second);
    await syncFrom(A.page);
    await syncFrom(B.page);
    assert.ok(!(await convsOf(B.page)).some((c) => c.id === second));

    // A scheduled task made on A runs only on A.
    const tid = await A.page.evaluate(async () => {
      const { put } = await import("./js/store.js");
      const { deviceId } = await import("./js/features/sync.js");
      const t = { id: "t-sync", name: "Bản tin", prompt: "x", schedule: { kind: "daily", time: "08:00" }, enabled: true, device: deviceId(), created: Date.now() };
      put("tasks", t);
      return t.id;
    });
    await syncFrom(A.page);
    await syncFrom(B.page);
    const runs = await B.page.evaluate(async (id) => { const { data } = await import("./js/store.js"); const { runsHere } = await import("./js/features/sync.js"); const t = data.tasks.find((x) => x.id === id); return t && runsHere(t); }, tid);
    assert.equal(runs, false);
    assert.deepEqual(A.errors, []);
    assert.deepEqual(B.errors, []);
  } finally {
    await A.ctx.close();
    await B.ctx.close();
  }
});

test("sync: create a private repo from Settings", () => withApp({ settings: { githubToken: "ghp_test" } }, async ({ page }) => {
  const g = syncRepo();
  await mockSyncRepo(page, g);
  await page.click("#openSettings");
  await page.getByRole("button", { name: /Đồng bộ iPhone ↔ Mac/ }).click();
  await page.fill('input[placeholder="ten-ban/luna-sync"]', "luna-du-lieu");
  await page.getByRole("button", { name: /Tạo repo riêng tư/ }).click();
  await page.waitForFunction(() => /Đã tạo repo riêng tư/.test(document.querySelector('.sheet p[role="status"]').textContent));
  assert.equal(await page.inputValue('input[placeholder="ten-ban/luna-sync"]'), "tester/luna-du-lieu");
  assert.deepEqual(g.created.map((c) => [c.name, c.private]), [["luna-du-lieu", true]]);
}));

test("read web page: a connection refused by the network reaches the model with its reason", () => withApp({ settings: { fetchProxy: "https://fetch.example.test" } }, async ({ page, log }) => {
  const why = "Không mở được kết nối bảo mật tới ginity.vn: chứng chỉ của trang không hợp lệ hoặc đã bị mạng bạn đang dùng thay thế — thường là mạng đang chặn trang này.";
  await page.route("**/fetch.example.test/fetch**", (r) => r.fulfill({ status: 502, json: { error: { message: why } } }));
  await sendMessage(page, `CALLTOOL ${JSON.stringify({ name: "fetch_url", args: { url: "https://ginity.vn/vi/blog/x" } })}`);
  await page.waitForFunction(() => /Xong:/.test([...document.querySelectorAll(".msg.assistant")].at(-1)?.textContent || ""));
  const toolMsg = log.filter((b) => b.stream).at(-1).messages.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /mạng đang chặn trang này/);
  assert.doesNotMatch(toolMsg.content, /^\{"error":"HTTP 502"\}$/);
}));
