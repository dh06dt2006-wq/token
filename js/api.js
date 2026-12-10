// API client for every AI source: OpenAI-compatible /chat/completions, and Claude's Messages API
// (anthropic.js). Which source a model belongs to is decided by providers.js.
import { settings, state, DEFAULT_BASE } from "./state.js";
import { sources, resolveModel, endpoint, modelKey } from "./providers.js";
import { toAnthropic, fromAnthropic, readAnthropicStream } from "./anthropic.js";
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

/** A network failure (no HTTP answer at all), explained for the platform it happened on. */
export class NetworkError extends Error {}

function explain(e, source) {
  if (e?.name === "AbortError" || !(e instanceof TypeError)) return e;
  let h = source.baseUrl;
  try { h = new URL(source.baseUrl).host; } catch {}
  const why = e.message || "Load failed";
  let msg;
  if (REMOTE) msg = `Mất kết nối tới máy tính (${why}). Kiểm tra máy tính còn bật Luna và Truy cập từ xa, và hai máy cùng mạng.`;
  else if (NATIVE) msg = `Không kết nối được tới ${source.name} (${h}): ${why}. Kiểm tra mạng của thiết bị và địa chỉ API trong Cài đặt → Nguồn AI.`;
  else if (location.protocol === "https:" && /^http:/.test(source.baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(source.baseUrl)) msg = `Trang https không được gọi địa chỉ http (${h}). Dùng địa chỉ https hoặc app Luna.`;
  else msg = `Trình duyệt không gọi được ${source.name} (${h}): ${why}. Thường là do nguồn này không cho gọi trực tiếp từ trình duyệt (CORS) hoặc mất mạng. Cách khắc phục: dùng app Luna cho iOS/macOS/Windows (không bị CORS), hoặc đặt proxy làm Base URL (README → Lỗi "Load failed").` + (/localhost|127\.0\.0\.1/.test(source.baseUrl) ? " Với Ollama, chạy nó với biến môi trường OLLAMA_ORIGINS=*." : "");
  return new NetworkError(msg);
}

/** A stream reader whose failures say "the connection dropped mid-answer" instead of a bare "Load failed". */
function streamReader(res, source) {
  const reader = res.body.getReader();
  return async () => {
    try {
      return await reader.read();
    } catch (e) {
      if (e?.name === "AbortError") throw e;
      const why = e?.message || "Load failed";
      throw new NetworkError(`Mất kết nối giữa chừng với ${source.name} (${why}). Phần đã nhận được giữ lại — bấm Tiếp tục hoặc Tạo lại.` +
        (PLATFORM === "ios" ? " Trên iPhone, bật “Tiếp tục trả lời khi Luna chạy nền” trong Cài đặt → Công cụ để khoá màn hình hoặc chuyển app không làm ngắt câu trả lời." : ""));
    }
  };
}

/** fetch() to a source, with its auth headers. */
export async function sourceFetch(source, path, opts = {}) {
  const { url, headers } = endpoint(source, path);
  try {
    return await proxyFetch(url, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  } catch (e) {
    throw explain(e, source);
  }
}

/** fetch() to the main source. */
export function apiFetch(path, opts = {}) {
  return sourceFetch(sources()[0], path, opts);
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

/** Model ids of one source (its preset list if the source does not list models). */
export async function listModels(source = sources()[0]) {
  try {
    const res = await ensureOk(await sourceFetch(source, "/models"));
    const j = await res.json();
    const ids = (j.data || j.models || []).map((m) => (typeof m === "string" ? m : m.id || m.name)).filter(Boolean).map((id) => String(id).replace(/^models\//, ""));
    return [...new Set(ids)].sort();
  } catch (e) {
    if (source.models?.length && !(e instanceof NetworkError)) return source.models;
    throw e;
  }
}

/**
 * One chat completion. Streams by default and calls onUpdate(result) as tokens arrive.
 * Resolves to { content, reasoning, toolCalls, finish, usage, firstTokenMs }.
 */
export async function complete({ model, messages, tools, toolChoice, stream = true, signal, onUpdate, maxTokens, temperature, turn }) {
  // iPhone app: tag answer requests so the native proxy can hand the rest to iOS if it suspends us.
  const turnHeader = turn && NATIVE && PLATFORM === "ios" ? { "X-Luna-Turn": `${turn.conv}/${turn.node}` } : {};
  // Last line of defence for the model list and the usage limit, whatever path got here.
  assertAllowed(model);
  checkQuota();
  const { source, model: id } = resolveModel(model);
  const mt = maxTokens ?? settings.maxTokens;
  const t0 = performance.now();
  if (source.kind === "anthropic") {
    const { body, headers } = toAnthropic({ model: id, messages, tools, toolChoice, stream, maxTokens: mt });
    const res = await ensureOk(await sourceFetch(source, "/messages", { method: "POST", headers: { "Content-Type": "application/json", ...headers, ...turnHeader }, body: JSON.stringify(body), signal }));
    const sse = (res.headers.get("content-type") || "").includes("event-stream") && res.body;
    const out = sse
      ? await readAnthropicStream(res, { content: "", reasoning: "", toolCalls: [], finish: null, usage: null, firstTokenMs: null }, t0, onUpdate, streamReader(res, source))
      : fromAnthropic(await res.json(), t0);
    if (!sse) onUpdate?.(out);
    recordUsage(model, out.usage, { messages, content: out.content + out.reasoning });
    return out;
  }
  const body = { model: id, messages, stream, temperature: Number(temperature ?? settings.temperature) };
  if (mt) body.max_tokens = Number(mt);
  if (tools?.length) body.tools = tools;
  if (tools?.length && toolChoice) body.tool_choice = toolChoice;
  const res = await ensureOk(
    await sourceFetch(source, "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...turnHeader },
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

  const read = streamReader(res, source);
  const dec = new TextDecoder();
  let buf = "", ended = false;
  outer: while (true) {
    const { value, done } = await read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") { ended = true; break outer; }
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
      if (choice.finish_reason) { out.finish = choice.finish_reason; ended = true; }
      if (j.usage) out.usage = j.usage;
      if (out.firstTokenMs == null && (d.content || d.reasoning_content || d.reasoning)) out.firstTokenMs = performance.now() - t0;
      onUpdate?.(out);
    }
  }
  // The connection closed without [DONE] or a finish reason: the server or the network cut it.
  if (!ended) out.finish = "interrupted";
  out.toolCalls = out.toolCalls.filter(Boolean);
  recordUsage(model, out.usage, { messages, content: out.content + out.reasoning + JSON.stringify(out.toolCalls) });
  return out;
}

/** Image generation (only if an image model is configured). Returns a data: or https: URL. */
export async function generateImage(prompt, signal) {
  if (!isAllowedAux(settings.imageModel)) throw new PolicyError(`Model ảnh “${settings.imageModel}” không nằm trong danh sách được phép.`);
  const { source, model: id } = resolveModel(settings.imageModel);
  const res = await ensureOk(
    await sourceFetch(source, "/images/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: id, prompt, n: 1, size: "1024x1024", response_format: "b64_json" }),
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
  const { source, model: id } = resolveModel(settings.sttModel);
  fd.append("model", id);
  fd.append("language", (settings.voiceLang || "vi-VN").slice(0, 2));
  const res = await ensureOk(await sourceFetch(source, "/audio/transcriptions", { method: "POST", body: fd }));
  return (await res.json()).text || "";
}

/**
 * Model keys from every source (main source first). Sources that fail are reported in
 * state.modelErrors; this throws only when all of them fail.
 */
let refreshSeq = 0, latestRefresh = null;
/** Lists the models of every ready source. Overlapping calls all get the newest call's result. */
export function refreshModels() {
  const seq = ++refreshSeq;
  const p = doRefresh(seq);
  latestRefresh = p;
  const follow = () => (seq === refreshSeq ? p : latestRefresh);
  return p.then(follow, (e) => (seq === refreshSeq ? Promise.reject(e) : latestRefresh));
}

async function doRefresh(seq) {
  const list = sources().filter((s) => s.main ? (s.key || REMOTE) : (s.key || !needsKey(s)));
  const results = await Promise.allSettled(list.map((s) => listModels(s)));
  if (seq !== refreshSeq) return []; // a newer refresh (sources changed meanwhile) owns the result
  const keys = [];
  state.modelErrors = {};
  results.forEach((r, i) => {
    if (r.status === "fulfilled") keys.push(...r.value.map((m) => modelKey(list[i], m)));
    else state.modelErrors[list[i].id] = r.reason?.message || String(r.reason);
  });
  if (!keys.length && results.some((r) => r.status === "rejected")) throw results.find((r) => r.status === "rejected").reason;
  if (keys.length) {
    state.models = keys;
    localStorage.setItem("fptchat.models", JSON.stringify(keys));
  }
  return keys;
}

/** Local servers (Ollama, LM Studio) need no key. */
export const needsKey = (s) => !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(s.baseUrl + "/");

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(fr.error);
  fr.readAsDataURL(blob);
});
