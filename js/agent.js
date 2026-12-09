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

const MAX_TOOL_ROUNDS = 6;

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
  const ws = workspacePrompt(findWorkspace(conv?.workspaceId));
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
export async function generate({ messages, model, node, signal, onUpdate, useTools = settings.toolsOn, joiner = "\n\n", conv }) {
  const opts = { workspace: findWorkspace(conv?.workspaceId), conv };
  const toolsOk = useTools && getCap(model, "tools") !== false;
  if (toolsOk && allServers().some((s) => s.enabled)) await loadMcpTools();
  let tools = toolsOk ? toolSchemas(opts) : null;
  const ctx = { sources: node.sources || [], images: node.images || [], outFiles: node.outFiles || [], signal, ...opts };
  node.steps ||= [];
  const convo = [...messages];
  const t0 = performance.now();
  let prefix = node.content ? node.content + joiner : "";
  let reasoningPrefix = node.reasoning || "";
  let tokens = 0;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    let r;
    try {
      r = await complete({
        model, messages: convo, tools, signal,
        onUpdate: (o) => {
          node.content = prefix + o.content;
          node.reasoning = reasoningPrefix + o.reasoning;
          onUpdate?.();
        },
      });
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

    if (!r.toolCalls.length || !tools || round === MAX_TOOL_ROUNDS) break;

    if (tools) setCap(model, "tools", true);
    convo.push({ role: "assistant", content: r.content || null, tool_calls: r.toolCalls.map((tc, i) => ({ ...tc, id: tc.id || `call_${round}_${i}` })) });
    for (const [i, tc] of r.toolCalls.entries()) {
      const step = { name: tc.function.name, label: getTool(tc.function.name)?.label || tc.function.name, args: tc.function.arguments, status: "running" };
      node.steps.push(step);
      onUpdate?.();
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
  if (!ctx.sources.length) delete node.sources;
  if (!ctx.images.length) delete node.images;
  if (!ctx.outFiles.length) delete node.outFiles;
  return node;
}
