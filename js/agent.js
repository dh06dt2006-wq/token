// One assistant turn: system prompt assembly, payload building and the tool-calling loop.
import { settings, state, getCap, setCap } from "./state.js";
import { complete, ApiError } from "./api.js";
import { toolSchemas, runTool, getTool } from "./tools.js";
import { skillsPrompt } from "./features/skills.js";
import { allServers, loadMcpTools } from "./features/mcp.js";
import { pathOf } from "./tree.js";
import { withFiles } from "./features/files.js";
import { projectPrompt } from "./features/projects.js";
import { currentStyle } from "./features/styles.js";
import { memoryPrompt } from "./features/memory.js";
import { findWorkspace, workspacePrompt } from "./features/workspace.js";

const DEFAULT_TOOL_ROUNDS = 20;
const SUBAGENT_TOOL_ROUNDS = 10;
/** Tool-calling rounds allowed in one answer (Cài đặt → Công cụ). Subagents get fewer. */
export function toolRoundLimit(depth = 0) {
  const n = Math.min(50, Math.max(5, Number(settings.toolRounds) || DEFAULT_TOOL_ROUNDS));
  return depth ? Math.min(n, SUBAGENT_TOOL_ROUNDS) : n;
}
const WRAP_UP = "Bạn đã dùng hết số lượt công cụ cho phép trong câu trả lời này. Không gọi thêm công cụ nào nữa; hãy trả lời đầy đủ ngay bây giờ dựa trên các kết quả công cụ ở trên, và nói rõ phần nào còn thiếu hoặc chưa kiểm tra được.";

/** The tool exchange as plain text, for a server that will not take tool messages without tools. */
function flattenTools(convo) {
  const out = [];
  const add = (role, text) => {
    const last = out.at(-1);
    if (last && last.role === role && typeof last.content === "string") last.content += "\n\n" + text;
    else out.push({ role, content: text });
  };
  const names = {};
  for (const m of convo) {
    if (m.role === "assistant" && m.tool_calls?.length) {
      for (const tc of m.tool_calls) names[tc.id] = tc.function?.name;
      add("assistant", [m.content, ...m.tool_calls.map((tc) => `[Đã gọi công cụ ${tc.function?.name}(${tc.function?.arguments || ""})]`)].filter(Boolean).join("\n"));
    } else if (m.role === "tool") add("user", `Kết quả công cụ ${names[m.tool_call_id] || ""}: ${m.content}`);
    else if (typeof m.content === "string") add(m.role, m.content);
    else out.push(m);
  }
  return out;
}

/** Why an answer ended early or empty, in words for the user (null when it ended normally). */
export function endNotice(node, ctx = {}) {
  const { thinkingOpen, answer } = splitThinking(node.content);
  const empty = !answer.trim() && !(ctx.images?.length || node.images?.length) && !(ctx.outFiles?.length || node.outFiles?.length);
  switch (node.finish) {
    case "interrupted":
      return "⚠️ Kết nối bị ngắt trước khi trả lời xong" + (thinkingOpen || empty ? " (model vẫn đang suy nghĩ)" : "") +
        ": máy chủ hoặc mạng đã đóng kết nối. Trên iPhone, việc khoá màn hình hoặc chuyển sang app khác khi đang chờ cũng gây ra lỗi này. Bấm Tiếp tục hoặc Tạo lại.";
    case "length":
      return empty ? "⚠️ Model đã dùng hết giới hạn token cho phần suy nghĩ nên chưa kịp trả lời. Bấm Tiếp tục, hoặc tăng/để trống “Số token tối đa” trong Cài đặt." : null;
    case "content_filter":
      return "⚠️ Nhà cung cấp AI đã chặn câu trả lời này (bộ lọc nội dung). Thử diễn đạt lại câu hỏi hoặc dùng model khác.";
    case "tool_limit":
      return `⚠️ Model đã dùng tối đa ${ctx.maxRounds || toolRoundLimit()} lượt công cụ mà chưa trả lời được. Bấm Tiếp tục, hoặc tăng “Số lượt dùng công cụ tối đa” trong Cài đặt → Công cụ.`;
    default:
      return empty && node.finish !== "refusal" ? "⚠️ Model không trả về nội dung nào. Thử Tạo lại hoặc chọn model khác." : null;
  }
}

export function splitThinking(text) {
  const m = (text || "").match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (!m) return { think: "", answer: text || "", thinkingOpen: false };
  return { think: m[1].trim(), answer: text.slice(m[0].length).trimStart(), thinkingOpen: !m[2] };
}

/** System prompt = global → project → style → memory → date. */
export function composeSystem(conv) {
  const parts = [];
  if (settings.system.trim()) parts.push(settings.system.trim());
  if (conv?.projectId) parts.push(projectPrompt(conv.projectId));
  const style = currentStyle();
  if (style.prompt) parts.push("Phong cách trả lời: " + style.prompt);
  const skills = skillsPrompt(conv);
  if (skills) parts.push(skills);
  const ws = workspacePrompt(findWorkspace(conv?.workspaceId), conv);
  if (ws) parts.push(ws);
  const mem = memoryPrompt();
  if (mem) parts.push(mem);
  if (state.voiceMode) parts.push("Người dùng đang trò chuyện bằng giọng nói: câu trả lời sẽ được đọc thành tiếng. Trả lời ngắn gọn (2–4 câu), tự nhiên như nói chuyện, không dùng markdown, bảng, danh sách hay code.");
  parts.push("Hôm nay là " + new Date().toLocaleDateString("vi-VN", { weekday: "long", year: "numeric", month: "long", day: "numeric" }) + ".");
  return parts.join("\n\n");
}

/** API messages for the thread ending at (and including) `upTo`. */
export function buildMessages(conv, upTo) {
  const out = [{ role: "system", content: composeSystem(conv) }];
  for (const n of pathOf(conv)) {
    if (n.role === "assistant") {
      const answer = splitThinking(n.content).answer;
      if (answer || !n.error) out.push({ role: "assistant", content: answer });
    } else {
      const text = withFiles(n.content || "", n.files);
      if (n.images?.length) {
        out.push({ role: "user", content: [{ type: "text", text }, ...n.images.map((url) => ({ type: "image_url", image_url: { url } }))] });
      } else out.push({ role: "user", content: text });
    }
    if (n === upTo) break;
  }
  return out;
}

/**
 * Generate into assistant node `node` (mutated as it streams; call onUpdate to repaint).
 * Handles tool calls in a loop, then fills node.content / reasoning / steps / sources / usage.
 */
export async function generate({ messages, model, node, signal, onUpdate, useTools = settings.toolsOn, joiner = "\n\n", conv, depth = 0, agentTitle }) {
  // depth > 0: a subagent (features/subagents.js) — fewer tools, and its tool prompts name it.
  const opts = { workspace: findWorkspace(conv?.workspaceId), conv, depth };
  const toolsOk = useTools && getCap(model, "tools") !== false;
  if (toolsOk && allServers().some((s) => s.enabled)) await loadMcpTools();
  let tools = toolsOk ? toolSchemas(opts) : null;
  const ctx = { sources: node.sources || [], images: node.images || [], outFiles: node.outFiles || [], signal, model, onUpdate, agentTitle, ...opts };
  node.steps ||= [];
  delete node.notice;
  const convo = [...messages];
  const t0 = performance.now();
  let prefix = node.content ? node.content + joiner : "";
  let reasoningPrefix = node.reasoning || "";
  let tokens = 0;
  const maxRounds = toolRoundLimit(depth);
  ctx.maxRounds = maxRounds;
  const stream = (o) => {
    node.content = prefix + o.content;
    node.reasoning = reasoningPrefix + o.reasoning;
    onUpdate?.();
  };

  for (let round = 0; round <= maxRounds; round++) {
    let r;
    try {
      r = await complete({
        model, messages: convo, tools, signal, onUpdate: stream, turn: conv && { conv: conv.id, node: node.id } });
    } catch (e) {
      // Model / server doesn't do function calling: remember that and retry plainly.
      if (tools && e instanceof ApiError && (e.status === 400 || e.status === 422 || /tool|function/i.test(e.message))) {
        setCap(model, "tools", false);
        tools = null;
        round--;
        continue;
      }
      throw e;
    }
    node.firstTokenMs ??= r.firstTokenMs;
    tokens += r.usage?.completion_tokens || 0;
    node.usage = r.usage ? { ...r.usage, completion_tokens: tokens || r.usage.completion_tokens } : node.usage;
    node.finish = r.finish;

    // Never run tools from a cut-off stream: their arguments may be half-written.
    if (r.finish === "interrupted") {
      if (splitThinking(node.content).thinkingOpen) node.content += "\n</think>\n"; // "Tiếp tục" then writes the answer, not more thinking
      break;
    }
    if (!r.toolCalls.length || !tools) break;
    if (round === maxRounds) {
      // Out of tool rounds: drop these calls and have the model answer from what it already has.
      const step = { name: "limit", label: `Đã dùng hết ${maxRounds} lượt công cụ — đang tổng hợp câu trả lời`, args: "", status: "done" };
      node.steps.push(step);
      prefix = node.content ? node.content + "\n\n" : "";
      reasoningPrefix = node.reasoning || "";
      onUpdate?.();
      const wrap = [...convo, { role: "user", content: WRAP_UP }];
      let w;
      try {
        w = await complete({ model, messages: wrap, tools, toolChoice: "none", signal, onUpdate: stream });
      } catch (e) {
        if (!(e instanceof ApiError) || signal?.aborted || (e.status && e.status >= 500)) throw e;
        // The server does not take tool_choice: same request as plain text, no tools.
        w = await complete({ model, messages: flattenTools(wrap), signal, onUpdate: stream });
      }
      tokens += w.usage?.completion_tokens || 0;
      node.usage = w.usage ? { ...w.usage, completion_tokens: tokens || w.usage.completion_tokens } : node.usage;
      node.finish = w.finish;
      if (w.toolCalls.length && !splitThinking(node.content).answer.trim()) node.finish = "tool_limit";
      break;
    }

    if (tools) setCap(model, "tools", true);
    convo.push({ role: "assistant", content: r.content || null, tool_calls: r.toolCalls.map((tc, i) => ({ ...tc, id: tc.id || `call_${round}_${i}` })) });
    for (const [i, tc] of r.toolCalls.entries()) {
      const step = { name: tc.function.name, label: getTool(tc.function.name)?.label || tc.function.name, args: tc.function.arguments, status: "running" };
      node.steps.push(step);
      onUpdate?.();
      ctx.step = step;
      const result = await runTool(tc.function.name, tc.function.arguments, ctx);
      step.status = result?.error ? "error" : "done";
      step.result = JSON.stringify(result).slice(0, 4000);
      node.sources = ctx.sources;
      node.images = ctx.images;
      node.outFiles = ctx.outFiles;
      onUpdate?.();
      convo.push({ role: "tool", tool_call_id: tc.id || `call_${round}_${i}`, content: JSON.stringify(result).slice(0, 20000) });
    }
    prefix = node.content ? node.content + "\n\n" : "";
    reasoningPrefix = node.reasoning || "";
  }
  node.ms = Math.round(performance.now() - t0);
  const notice = endNotice(node, ctx);
  if (notice) node.notice = notice;
  if (!ctx.sources.length) delete node.sources;
  if (!ctx.images.length) delete node.images;
  if (!ctx.outFiles.length) delete node.outFiles;
  return node;
}
