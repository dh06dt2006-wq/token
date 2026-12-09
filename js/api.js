// OpenAI-compatible API client (FPT AI Marketplace: https://token-api.fpt.ai/v1).
import { settings, state, DEFAULT_BASE } from "./state.js";
import { NATIVE, PLATFORM, native } from "./native.js";
import { REMOTE, rfetch, remoteInfo } from "./remote-env.js";
import { assertAllowed, isAllowedAux, PolicyError } from "./features/policy.js";
import { checkQuota, recordUsage } from "./features/usage.js";

// Remote access: always the computer's API (its key only works there).
export const apiUrl = (path) => ((REMOTE && remoteInfo.baseUrl) || settings.baseUrl || DEFAULT_BASE).replace(/\/+$/, "") + path;

/**
 * fetch() that works around CORS: in the native app every https request is proxied through
 * Swift (AppSchemeHandler), elsewhere it is a plain fetch.
 */
export async function proxyFetch(url, opts = {}) {
  // Remote access: the computer makes the request (and adds its API key).
  if (REMOTE) return rfetch("/__remote__/proxy?u=" + encodeURIComponent(url), opts);
  if (!NATIVE) return fetch(url, opts);
  const { body, ...rest } = opts;
  let q = "/__proxy__?u=" + encodeURIComponent(url);
  // Electron hands request bodies (FormData included) to the proxy as they are.
  if (PLATFORM === "windows") return fetch(q, opts);
  if (body != null) {
    if (typeof body !== "string") throw new Error("Native proxy only supports string bodies");
    q += "&b=" + encodeURIComponent(await native("stashBody", { body }));
  }
  return fetch(q, rest);
}

export function apiFetch(path, opts = {}) {
  const headers = { Authorization: `Bearer ${settings.apiKey}`, ...(opts.headers || {}) };
  return proxyFetch(apiUrl(path), { ...opts, headers });
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function ensureOk(res) {
  if (res.ok) return res;
  let detail = await res.text();
  try {
    const j = JSON.parse(detail);
    detail = j.error?.message || j.message || j.detail || detail;
    if (typeof detail !== "string") detail = JSON.stringify(detail);
  } catch {}
  throw new ApiError(res.status, `Lỗi ${res.status}: ${String(detail).slice(0, 500)}`);
}

export async function listModels() {
  const res = await ensureOk(await apiFetch("/models"));
  const j = await res.json();
  return (j.data || j.models || []).map((m) => (typeof m === "string" ? m : m.id)).filter(Boolean).sort();
}

/**
 * One chat completion. Streams by default and calls onUpdate(result) as tokens arrive.
 * Resolves to { content, reasoning, toolCalls, finish, usage, firstTokenMs }.
 */
export async function complete({ model, messages, tools, stream = true, signal, onUpdate, maxTokens, temperature }) {
  // Last line of defence for the model list and the usage limit, whatever path got here.
  assertAllowed(model);
  checkQuota();
  const body = { model, messages, stream, temperature: Number(temperature ?? settings.temperature) };
  const mt = maxTokens ?? settings.maxTokens;
  if (mt) body.max_tokens = Number(mt);
  if (tools?.length) body.tools = tools;
  const t0 = performance.now();
  const res = await ensureOk(
    await apiFetch("/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    })
  );
  const out = { content: "", reasoning: "", toolCalls: [], finish: null, usage: null, firstTokenMs: null };
  const ctype = res.headers.get("content-type") || "";
  if (!stream || !ctype.includes("event-stream") || !res.body) {
    const j = await res.json();
    const c = j.choices?.[0] || {};
    const m = c.message || {};
    out.content = m.content || "";
    out.reasoning = m.reasoning_content || m.reasoning || "";
    out.toolCalls = m.tool_calls || [];
    out.finish = c.finish_reason;
    out.usage = j.usage || null;
    out.firstTokenMs = performance.now() - t0;
    onUpdate?.(out);
    recordUsage(model, out.usage, { messages, content: out.content + out.reasoning });
    return out;
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  outer: while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") break outer;
      let j;
      try {
        j = JSON.parse(payload);
      } catch {
        continue;
      }
      if (j.error) throw new ApiError(500, j.error.message || JSON.stringify(j.error));
      const choice = j.choices?.[0] || {};
      const d = choice.delta || {};
      if (d.reasoning_content) out.reasoning += d.reasoning_content;
      else if (d.reasoning) out.reasoning += d.reasoning;
      if (d.content) out.content += d.content;
      for (const tc of d.tool_calls || []) {
        const slot = (out.toolCalls[tc.index ?? 0] ||= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.function.name += tc.function.name;
        if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
      }
      if (choice.finish_reason) out.finish = choice.finish_reason;
      if (j.usage) out.usage = j.usage;
      if (out.firstTokenMs == null && (d.content || d.reasoning_content || d.reasoning)) out.firstTokenMs = performance.now() - t0;
      onUpdate?.(out);
    }
  }
  out.toolCalls = out.toolCalls.filter(Boolean);
  recordUsage(model, out.usage, { messages, content: out.content + out.reasoning + JSON.stringify(out.toolCalls) });
  return out;
}

/** Image generation (only if an image model is configured). Returns a data: or https: URL. */
export async function generateImage(prompt, signal) {
  if (!isAllowedAux(settings.imageModel)) throw new PolicyError(`Model ảnh “${settings.imageModel}” không nằm trong danh sách được phép.`);
  const res = await ensureOk(
    await apiFetch("/images/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: settings.imageModel, prompt, n: 1, size: "1024x1024", response_format: "b64_json" }),
      signal,
    })
  );
  const j = await res.json();
  const d = j.data?.[0] || {};
  if (d.b64_json) return "data:image/png;base64," + d.b64_json;
  // Keep the picture inside the app (the page's CSP blocks remote images), so fetch it now.
  if (d.url) {
    try {
      const r = await proxyFetch(d.url, { signal });
      if (r.ok) return await blobToDataUrl(await r.blob());
    } catch {}
    return d.url;
  }
  throw new Error("API không trả về ảnh");
}

/** Speech-to-text through /audio/transcriptions (browser only: multipart bodies can't use the native proxy). */
export async function transcribe(blob) {
  if (!isAllowedAux(settings.sttModel)) throw new PolicyError(`Model giọng nói “${settings.sttModel}” không nằm trong danh sách được phép.`);
  const fd = new FormData();
  fd.append("file", blob, "speech.webm");
  fd.append("model", settings.sttModel);
  fd.append("language", (settings.voiceLang || "vi-VN").slice(0, 2));
  const res = await ensureOk(await proxyFetch(apiUrl("/audio/transcriptions"), { method: "POST", headers: { Authorization: `Bearer ${settings.apiKey}` }, body: fd }));
  return (await res.json()).text || "";
}

export async function refreshModels() {
  const list = await listModels();
  if (list.length) {
    state.models = list;
    localStorage.setItem("fptchat.models", JSON.stringify(list));
  }
  return list;
}

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(fr.error);
  fr.readAsDataURL(blob);
});
