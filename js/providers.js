// AI sources ("nguồn"): Luna can use several providers at once. The main source keeps the
// original settings (settings.baseUrl / settings.apiKey), so older data and the native shells keep
// working; extra sources live in settings.providers, their keys in settings.providerKeys (a secret).
//
// A model is named by a key: plain "<model id>" for the main source, "<source id>:<model id>" for an
// extra source (source ids look like "p_ab12cd", so a model id containing ":" is still fine).
import { settings, DEFAULT_BASE } from "./state.js";
import { REMOTE, remoteInfo } from "./remote-env.js";

/** kind "openai": OpenAI-compatible /chat/completions. kind "anthropic": Claude's Messages API. */
export const PRESETS = [
  { preset: "fpt", name: "FPT AI Marketplace", baseUrl: DEFAULT_BASE, kind: "openai", keyHint: "marketplace.fptcloud.com" },
  { preset: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", kind: "openai", keyHint: "platform.openai.com/api-keys" },
  { preset: "anthropic", name: "Anthropic Claude", baseUrl: "https://api.anthropic.com/v1", kind: "anthropic", keyHint: "console.anthropic.com",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"] },
  { preset: "gemini", name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", kind: "openai", keyHint: "aistudio.google.com/apikey" },
  { preset: "openrouter", name: "OpenRouter (hàng trăm model)", baseUrl: "https://openrouter.ai/api/v1", kind: "openai", keyHint: "openrouter.ai/keys" },
  { preset: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", kind: "openai", keyHint: "console.groq.com/keys" },
  { preset: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", kind: "openai", keyHint: "platform.deepseek.com" },
  { preset: "mistral", name: "Mistral", baseUrl: "https://api.mistral.ai/v1", kind: "openai", keyHint: "console.mistral.ai" },
  { preset: "xai", name: "xAI Grok", baseUrl: "https://api.x.ai/v1", kind: "openai", keyHint: "console.x.ai" },
  { preset: "ollama", name: "Ollama (chạy trên máy)", baseUrl: "http://localhost:11434/v1", kind: "openai", noKey: true },
  { preset: "lmstudio", name: "LM Studio (chạy trên máy)", baseUrl: "http://localhost:1234/v1", kind: "openai", noKey: true },
  { preset: "custom", name: "Tuỳ chỉnh (OpenAI-compatible)", baseUrl: "", kind: "openai" },
];

const trim = (u) => String(u || "").trim().replace(/\/+$/, "");
const host = (u) => { try { return new URL(u).host; } catch { return ""; } };

export const kindOf = (baseUrl) => (/(^|\.)anthropic\.com$/i.test(host(baseUrl)) ? "anthropic" : "openai");
export const presetFor = (baseUrl) => PRESETS.find((p) => p.baseUrl && trim(p.baseUrl) === trim(baseUrl)) || null;

/** The main source (settings.baseUrl / apiKey; on a remote phone, the computer's). */
function mainSource() {
  const baseUrl = trim((REMOTE && remoteInfo.baseUrl) || settings.baseUrl || DEFAULT_BASE);
  const p = presetFor(baseUrl);
  return { id: "main", name: p?.name || host(baseUrl) || "Nguồn chính", baseUrl, kind: kindOf(baseUrl), key: REMOTE ? "" : settings.apiKey, main: true, models: p?.models };
}

/** Every source in use (main first). On a remote phone: the computer's sources, without keys. */
export function sources({ all = false } = {}) {
  const extra = REMOTE ? remoteInfo.providers || [] : (settings.providers || []).filter((p) => all || p.enabled !== false);
  return [mainSource(), ...extra.map((p) => ({
    id: p.id, name: p.name || host(p.baseUrl), baseUrl: trim(p.baseUrl), kind: p.kind || kindOf(p.baseUrl), enabled: p.enabled !== false,
    key: REMOTE ? "" : (settings.providerKeys || {})[p.id] || "", models: presetFor(p.baseUrl)?.models,
  }))];
}

export const sourceById = (id) => sources({ all: true }).find((s) => s.id === id) || null;

/** "p_x:model" -> { source, model }; anything else -> the main source. */
export function resolveModel(key) {
  const m = /^(p_[a-z0-9]+):([\s\S]+)$/.exec(key || "");
  if (m) { const s = sources().find((x) => x.id === m[1]); if (s) return { source: s, model: m[2] }; }
  return { source: mainSource(), model: key || "" };
}

export const modelKey = (source, model) => (source.main ? model : `${source.id}:${model}`);

/** Display name: "model · Source" for extra sources. */
export function modelLabel(key) {
  if (!key) return "";
  const { source, model } = resolveModel(key);
  return source.main ? model : `${model} · ${source.name}`;
}

/** URL + auth headers for a request to `source`. */
export function endpoint(source, path) {
  const headers = {};
  if (source.kind === "anthropic") {
    if (source.key) headers["x-api-key"] = source.key;
    headers["anthropic-version"] = "2023-06-01";
    // Lets the web version call Claude straight from the browser (the key is the user's own).
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (source.key) headers.Authorization = `Bearer ${source.key}`;
  return { url: source.baseUrl + path, headers };
}

export const newSourceId = () => "p_" + Math.random().toString(36).slice(2, 8);
