// Deep research: plan several web searches, read the best pages, look for gaps (up to 2 rounds),
// then write a cited report. Runs in place of agent.generate() for one assistant node, so the usual
// stop button, branches, export and read-aloud all work. Every outside request goes through
// runTool(), i.e. through the privacy guard (approveTool).
import { settings } from "../state.js";
import { complete } from "../api.js";
import { runTool, getTool } from "../tools.js";
import { splitThinking } from "../agent.js";

const MAX_ROUNDS = 2;
const MAX_QUERIES = 6;
const MAX_READS = 3;

function lastUserText(messages) {
  const m = [...messages].reverse().find((x) => x.role === "user");
  if (!m) return "";
  return typeof m.content === "string" ? m.content : (m.content.find((p) => p.type === "text")?.text || "");
}

/** First JSON object in a model reply (tolerates ```json fences and <think> blocks). */
export function parseJsonReply(text) {
  const s = splitThinking(text || "").answer;
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

async function askJson(model, system, user, signal) {
  const r = await complete({ model, stream: false, temperature: 0.2, maxTokens: 800, signal, messages: [{ role: "system", content: system }, { role: "user", content: user }] });
  return parseJsonReply(r.content);
}

const cleanQueries = (list, seen) => [...new Set((Array.isArray(list) ? list : []).map((q) => String(q).trim()).filter((q) => q && q.length < 300 && !seen.has(q.toLowerCase())))].slice(0, MAX_QUERIES);

export async function research({ messages, model, node, signal, onUpdate, conv }) {
  if (!settings.tavilyKey) throw new Error("Nghiên cứu sâu cần Tavily API key để tìm kiếm web. Nhập key trong Cài đặt → Công cụ (miễn phí tại tavily.com).");
  const question = lastUserText(messages).trim();
  const t0 = performance.now();
  node.steps = [];
  node.content = "";
  const ctx = { sources: [], images: [], outFiles: [], signal, conv };
  const step = (label, args) => {
    const s = { name: "research", label, args: JSON.stringify(args || {}), status: "running" };
    node.steps.push(s);
    onUpdate?.();
    return s;
  };
  const finish = (s, result, status = "done") => { s.status = status; s.result = result; onUpdate?.(); };
  const check = () => { if (signal?.aborted) throw new DOMException("Aborted", "AbortError"); };

  // 1. Plan
  const today = new Date().toLocaleDateString("vi-VN");
  const sPlan = step("Lập kế hoạch nghiên cứu", { question: question.slice(0, 120) });
  const plan = await askJson(model,
    `Bạn là trợ lý nghiên cứu. Hôm nay là ${today}. Lập kế hoạch nghiên cứu cho câu hỏi của người dùng: chia thành 3–${MAX_QUERIES} truy vấn tìm kiếm web ngắn, cụ thể, bao quát các khía cạnh khác nhau (dùng tiếng Anh cho chủ đề quốc tế, tiếng Việt cho chủ đề Việt Nam). Chỉ trả về JSON: {"queries": ["…", "…"]}`,
    question, signal).catch((e) => { if (e.name === "AbortError") throw e; return null; });
  const seen = new Set();
  let queries = cleanQueries(plan?.queries, seen);
  if (!queries.length) queries = [question.slice(0, 250)];
  finish(sPlan, queries.map((q, i) => `${i + 1}. ${q}`).join("\n"));

  const findings = []; // {n, title, url, content}
  const read = new Set();
  for (let round = 0; round < MAX_ROUNDS && queries.length; round++) {
    // 2. Search
    for (const q of queries) {
      check();
      seen.add(q.toLowerCase());
      const s = step("Tìm kiếm", { query: q });
      const r = await runTool("web_search", JSON.stringify({ query: q }), ctx);
      if (r?.error) {
        finish(s, r.error, "error");
        if (/không cho phép/i.test(r.error)) throw new Error("Đã dừng nghiên cứu vì bạn không cho phép gửi truy vấn ra ngoài.");
        continue;
      }
      for (const x of r.results || []) if (!findings.some((f) => f.url === x.url)) findings.push({ ...x });
      finish(s, (r.results || []).map((x) => `[${x.n}] ${x.title}`).join("\n") || "Không có kết quả");
    }
    // 3. Read the most promising pages in full, when this platform can fetch arbitrary pages.
    if (getTool("fetch_url")?.enabled?.()) {
      const picks = findings.filter((f) => !read.has(f.url)).slice(0, round ? 1 : MAX_READS - 1);
      for (const f of picks) {
        check();
        read.add(f.url);
        const s = step("Đọc trang", { url: f.url });
        const r = await runTool("fetch_url", JSON.stringify({ url: f.url }), ctx);
        if (r?.error || !r?.text) { finish(s, r?.error || "Trang trống", "error"); continue; }
        f.content = r.text.slice(0, 4000);
        finish(s, `${r.title || f.title}: ${r.text.length.toLocaleString("vi-VN")} ký tự`);
      }
    }
    if (round === MAX_ROUNDS - 1) break;
    // 4. Gaps → another round?
    check();
    const sGap = step("Đánh giá thông tin còn thiếu", {});
    const digest = findings.map((f) => `[${f.n}] ${f.title}: ${(f.content || "").slice(0, 300)}`).join("\n").slice(0, 12000);
    const gap = await askJson(model,
      `Bạn là trợ lý nghiên cứu. Đánh giá xem các kết quả tìm kiếm dưới đây đã đủ để trả lời đầy đủ, chính xác câu hỏi chưa. Nếu còn thiếu khía cạnh quan trọng, đề xuất tối đa 3 truy vấn bổ sung. Chỉ trả về JSON: {"enough": true|false, "queries": ["…"]}`,
      `Câu hỏi: ${question}\n\nKết quả đã có:\n${digest}`, signal).catch((e) => { if (e.name === "AbortError") throw e; return null; });
    queries = gap && gap.enough === false ? cleanQueries(gap.queries, seen).slice(0, 3) : [];
    finish(sGap, queries.length ? "Tìm thêm:\n" + queries.join("\n") : "Đã đủ thông tin");
  }
  check();
  if (!findings.length) throw new Error("Không tìm được nguồn nào cho câu hỏi này. Thử diễn đạt lại?");

  // 5. Report (streamed)
  const sWrite = step("Viết báo cáo", { sources: findings.length });
  const material = findings.map((f) => `[${f.n}] ${f.title}\nURL: ${f.url}\n${(f.content || "").slice(0, read.has(f.url) ? 4000 : 900)}`).join("\n\n---\n\n").slice(0, 60000);
  const history = messages.filter((m) => m.role !== "system").slice(-7, -1);
  const r = await complete({
    model, signal,
    messages: [
      { role: "system", content: `Bạn là chuyên gia nghiên cứu. Hôm nay là ${today}. Viết một báo cáo nghiên cứu bằng ngôn ngữ của người dùng, dựa CHỈ trên các nguồn được cung cấp. Cấu trúc: "## Tóm tắt" (3–5 ý chính), các phần nội dung có tiêu đề, "## Kết luận". Mỗi khẳng định quan trọng phải trích dẫn nguồn bằng số trong ngoặc vuông, ví dụ [1] hoặc [2][3]. Nêu rõ nếu các nguồn mâu thuẫn hoặc thiếu thông tin. Không bịa nguồn, không thêm danh sách nguồn ở cuối (ứng dụng tự hiển thị).` },
      ...history,
      { role: "user", content: `Câu hỏi nghiên cứu: ${question}\n\nNguồn:\n\n${material}` },
    ],
    onUpdate: (o) => { node.content = o.content; node.reasoning = o.reasoning; onUpdate?.(); },
  });
  node.content = r.content;
  node.usage = r.usage;
  node.finish = r.finish;
  node.firstTokenMs = r.firstTokenMs;
  node.sources = ctx.sources.filter((s) => findings.some((f) => f.n === s.n));
  node.ms = Math.round(performance.now() - t0);
  finish(sWrite, `${findings.length} nguồn`);
  return node;
}
