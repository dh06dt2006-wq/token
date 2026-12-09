// Parallel subagents: the model splits a big job into independent pieces (the run_subagents tool),
// each piece runs as its own small agent (own conversation, own tool loop) at the same time as the
// others, and the results go back to the main model, which writes the final answer.
//
// Subagents share the conversation's context (workspace, skills, project, privacy guard), the stop
// button and every limit that complete() enforces (allowed models, usage quota). They cannot start
// subagents themselves, schedule tasks or save memories.
import { settings } from "../state.js";

export const MAX_TASKS = 8;
const PREVIEW = 160;
const RESULT_CHARS = 6000;

const clampParallel = () => Math.min(6, Math.max(1, Number(settings.subagentMax) || 3));

const subSystem = (base, title, total) => [
  base,
  `Bạn là một subagent (1 trong ${total}) do trợ lý chính giao việc: "${title}". Các subagent khác đang làm các phần còn lại cùng lúc.`,
  "Chỉ làm đúng phần việc được giao, dùng công cụ khi cần. Không hỏi lại người dùng — nếu thiếu thông tin, nêu giả định. " +
    "Trả về kết quả súc tích, đầy đủ dữ kiện để trợ lý chính tổng hợp; khi dùng nguồn web thì trích dẫn [n].",
].filter(Boolean).join("\n\n");

/** Runs `items` through `worker` with at most `limit` at a time. */
async function pool(items, limit, worker) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(lanes);
}

/** Moves a subagent's sources into the parent's list and renumbers its [n] citations to match. */
function mergeSources(answer, own, parent) {
  const map = new Map();
  for (const s of own) {
    const n = parent.length + 1;
    parent.push({ ...s, n });
    map.set(s.n, n);
  }
  return answer.replace(/\[(\d+)\]/g, (m, k) => (map.has(+k) ? `[${map.get(+k)}]` : m));
}

/** The run_subagents tool. `ctx` is the main turn's tool context (see agent.js generate). */
export async function runSubagents({ tasks } = {}, ctx) {
  const list = (Array.isArray(tasks) ? tasks : [])
    .map((t, i) => ({ title: String(t?.title || `Việc ${i + 1}`).slice(0, 80), prompt: String(t?.prompt || "").trim() }))
    .filter((t) => t.prompt)
    .slice(0, MAX_TASKS);
  if (!list.length) return { error: "Cần ít nhất một việc có prompt" };
  const { generate, composeSystem, splitThinking } = await import("../agent.js");
  const step = ctx.step || {};
  step.agents = list.map((t) => ({ title: t.title, status: "queued", preview: "", tools: 0 }));
  ctx.onUpdate?.();
  const base = composeSystem(ctx.conv);
  const model = settings.subagentModel?.trim() || ctx.model;
  const results = new Array(list.length);

  await pool(list, clampParallel(), async (t, i) => {
    const view = step.agents[i];
    if (ctx.signal?.aborted) { view.status = "error"; view.preview = "Đã dừng"; results[i] = { title: t.title, ok: false, error: "Đã dừng" }; return; }
    view.status = "running";
    ctx.onUpdate?.();
    const node = { role: "assistant", content: "", steps: [] };
    try {
      await generate({
        messages: [{ role: "system", content: subSystem(base, t.title, list.length) }, { role: "user", content: t.prompt }],
        model, node, signal: ctx.signal, conv: ctx.conv, useTools: settings.toolsOn, depth: (ctx.depth || 0) + 1, agentTitle: t.title,
        onUpdate: () => {
          view.tools = node.steps.length;
          view.preview = splitThinking(node.content).answer.replace(/\s+/g, " ").slice(-PREVIEW);
          ctx.onUpdate?.();
        },
      });
      let answer = splitThinking(node.content).answer.trim();
      answer = mergeSources(answer, node.sources || [], ctx.sources);
      for (const u of node.images || []) ctx.images.push(u);
      for (const f of node.outFiles || []) ctx.outFiles.push(f);
      const cut = node.finish === "interrupted";
      const ok = !!answer && !cut;
      view.status = ok ? "done" : "error";
      view.preview = ok ? answer.replace(/\s+/g, " ").slice(0, PREVIEW) : node.notice || "Không có kết quả";
      results[i] = { title: t.title, ok, answer: answer.slice(0, RESULT_CHARS), ...(ok ? {} : { error: node.notice || "Không có kết quả" }), tools_used: node.steps.map((s) => s.name) };
    } catch (e) {
      view.status = "error";
      view.preview = e.name === "AbortError" ? "Đã dừng" : e.message;
      results[i] = { title: t.title, ok: false, error: view.preview };
      if (e.name === "AbortError") throw e;
    } finally {
      ctx.onUpdate?.();
    }
  });

  const done = results.filter((r) => r.ok).length;
  return {
    results,
    note: `${done}/${results.length} subagent hoàn thành. Hãy tổng hợp các kết quả thành một câu trả lời hoàn chỉnh cho người dùng` +
      (done < results.length ? "; nói rõ phần nào chưa làm được." : ".") + (ctx.sources.length ? " Giữ nguyên số trích dẫn [n]." : ""),
  };
}

export const SUBAGENT_TOOL = {
  label: "Subagent song song",
  schema: {
    description:
      "Giao nhiều việc độc lập cho các subagent chạy SONG SONG, mỗi subagent có công cụ riêng (tìm web, đọc/sửa file workspace, máy tính…), rồi nhận lại kết quả để tổng hợp. " +
      "Dùng khi việc lớn tách được thành 2–8 phần không phụ thuộc nhau: nghiên cứu nhiều chủ đề/đối thủ, đọc hoặc sửa nhiều file khác nhau, so sánh nhiều phương án, viết nhiều phần. " +
      "Không dùng cho câu hỏi đơn giản hoặc các bước phải làm theo thứ tự. Mỗi prompt phải tự đủ ngữ cảnh (subagent không thấy cuộc trò chuyện).",
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array", minItems: 1, maxItems: MAX_TASKS,
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Tên ngắn của việc" },
              prompt: { type: "string", description: "Yêu cầu đầy đủ, tự đủ ngữ cảnh, cho subagent" },
            },
            required: ["title", "prompt"],
          },
        },
      },
      required: ["tasks"],
    },
  },
  run: (args, ctx) => runSubagents(args, ctx),
};
