// Claude through Anthropic's own Messages API (POST /v1/messages), translated to and from the
// OpenAI-style messages the rest of the app uses. Result shape matches api.complete():
// { content, reasoning, toolCalls, finish, usage, firstTokenMs }.

/** Models that take the server-side refusal fallback (they decline some requests by policy). */
const FALLBACK_MODELS = /^claude-(opus-5|opus-5-5|fable-5|fable-5-[12]|sonnet-5-5)$/;

function imageBlock(url) {
  const m = /^data:(image\/[a-z+.-]+);base64,(.*)$/i.exec(url || "");
  return m ? { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } } : { type: "image", source: { type: "url", url } };
}

/** OpenAI chat messages + tools -> a Messages API request body. */
export function toAnthropic({ model, messages, tools, toolChoice, stream, maxTokens }) {
  const system = messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : "")).filter(Boolean).join("\n\n");
  const out = [];
  const push = (role, blocks) => {
    const last = out.at(-1);
    // Tool results must sit together in the user turn right after the tool calls.
    if (last && last.role === role && role === "user" && blocks.every((b) => b.type === "tool_result") && last.content.every((b) => b.type === "tool_result")) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") { push("user", [{ type: "tool_result", tool_use_id: m.tool_call_id, content: String(m.content ?? "") }]); continue; }
    const blocks = [];
    if (typeof m.content === "string") { if (m.content.trim()) blocks.push({ type: "text", text: m.content }); }
    else for (const p of m.content || []) {
      if (p.type === "text" && p.text) blocks.push({ type: "text", text: p.text });
      else if (p.type === "image_url") blocks.push(imageBlock(p.image_url?.url));
    }
    for (const tc of m.tool_calls || []) {
      let input = {};
      try { input = JSON.parse(tc.function?.arguments || "{}"); } catch {}
      blocks.push({ type: "tool_use", id: tc.id, name: tc.function?.name, input });
    }
    if (blocks.length) push(m.role === "assistant" ? "assistant" : "user", blocks);
  }
  const body = { model, max_tokens: Number(maxTokens) || (/^claude-3/.test(model) ? 4096 : 16000), messages: out, stream: !!stream };
  if (system) body.system = system;
  if (tools?.length) body.tools = tools.map((t) => ({ name: t.function.name, description: t.function.description || "", input_schema: t.function.parameters || { type: "object", properties: {} } }));
  if (tools?.length && toolChoice) body.tool_choice = { type: toolChoice === "required" ? "any" : toolChoice };
  const headers = {};
  if (FALLBACK_MODELS.test(model)) {
    body.fallbacks = "default";
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
  }
  return { body, headers };
}

const FINISH = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", tool_use: "tool_calls", pause_turn: "length", refusal: "refusal" };
const REFUSED = "\n\n_(Claude đã từ chối yêu cầu này.)_";

const usageOf = (u = {}) => ({
  prompt_tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
  completion_tokens: u.output_tokens || 0,
});

/** Non-streaming response -> result. */
export function fromAnthropic(j, t0) {
  const out = { content: "", reasoning: "", toolCalls: [], finish: FINISH[j.stop_reason] || j.stop_reason || null, usage: j.usage ? usageOf(j.usage) : null, firstTokenMs: performance.now() - t0 };
  for (const b of j.content || []) {
    if (b.type === "text") out.content += b.text;
    else if (b.type === "thinking" && b.thinking) out.reasoning += b.thinking;
    else if (b.type === "tool_use") out.toolCalls.push({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input || {}) } });
  }
  if (out.finish === "refusal") out.content += REFUSED;
  return out;
}

/** Reads a Messages API SSE stream into `out`, calling onUpdate as text arrives. */
export async function readAnthropicStream(res, out, t0, onUpdate, read) {
  if (!read) { const reader = res.body.getReader(); read = () => reader.read(); }
  const dec = new TextDecoder();
  const slots = {}; // content block index -> tool call
  let buf = "", usage = {}, ended = false;
  for (;;) {
    const { value, done } = await read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      let ev;
      try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev.type === "error") throw Object.assign(new Error(ev.error?.message || "Lỗi từ Claude"), { status: 500 });
      if (ev.type === "message_stop") ended = true;
      if (ev.type === "message_start") usage = { ...usage, ...(ev.message?.usage || {}) };
      else if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
        const tc = { id: ev.content_block.id, type: "function", function: { name: ev.content_block.name, arguments: "" } };
        slots[ev.index] = tc;
        out.toolCalls.push(tc);
      } else if (ev.type === "content_block_delta") {
        const d = ev.delta || {};
        if (d.type === "text_delta") out.content += d.text;
        else if (d.type === "thinking_delta") out.reasoning += d.thinking;
        else if (d.type === "input_json_delta" && slots[ev.index]) slots[ev.index].function.arguments += d.partial_json;
        if (out.firstTokenMs == null && (d.text || d.thinking)) out.firstTokenMs = performance.now() - t0;
      } else if (ev.type === "message_delta") {
        if (ev.delta?.stop_reason) { out.finish = FINISH[ev.delta.stop_reason] || ev.delta.stop_reason; ended = true; }
        usage = { ...usage, ...(ev.usage || {}) };
      }
      onUpdate?.(out);
    }
  }
  if (!ended) out.finish = "interrupted"; // closed before message_stop
  for (const tc of out.toolCalls) if (!tc.function.arguments) tc.function.arguments = "{}";
  out.usage = usageOf(usage);
  if (out.finish === "refusal") { out.content += REFUSED; onUpdate?.(out); }
  return out;
}
