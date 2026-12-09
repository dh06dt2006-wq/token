// AI sources on the computer (mirror of js/providers.js): which address and key a model key uses.
// Main source: config.baseUrl + secret "apiKey". Extra sources: config.providers + secret
// "providerKeys" (JSON {id: key}). Model keys of extra sources look like "p_ab12cd:<model>".
"use strict";

const trim = (u) => String(u || "").replace(/\/+$/, "");
const kindOf = (base) => { try { return /(^|\.)anthropic\.com$/i.test(new URL(base).hostname) ? "anthropic" : "openai"; } catch { return "openai"; } };

function providerKeys(getSecret) {
  try { return JSON.parse(getSecret("providerKeys") || "{}") || {}; } catch { return {}; }
}

/** All sources with their keys: [{id, baseUrl, kind, key}], main first. */
function all(cfg, getSecret) {
  const keys = providerKeys(getSecret);
  const main = { id: "main", baseUrl: trim(cfg.baseUrl), kind: kindOf(cfg.baseUrl), key: getSecret("apiKey") || "" };
  const extra = (Array.isArray(cfg.providers) ? cfg.providers : []).filter((p) => p && p.id && p.baseUrl && p.enabled !== false)
    .map((p) => ({ id: String(p.id), baseUrl: trim(p.baseUrl), kind: p.kind === "anthropic" ? "anthropic" : kindOf(p.baseUrl), key: keys[p.id] || "" }));
  // Not an AI source: lets a phone on Remote access use GitHub workspaces with the computer's token.
  const github = { id: "github", baseUrl: "https://api.github.com", kind: "openai", key: getSecret("githubToken") || "", internal: true };
  return [main, ...extra, github];
}

/** model key -> { source, model } */
function resolve(modelKey, cfg, getSecret) {
  const list = all(cfg, getSecret);
  const m = /^(p_[a-z0-9]+):([\s\S]+)$/.exec(String(modelKey || ""));
  const s = m && list.find((x) => x.id === m[1]);
  return s ? { source: s, model: m[2] } : { source: list[0], model: String(modelKey || "") };
}

/** The source whose address the URL is under (for adding its key to a phone's request). */
function forUrl(href, cfg, getSecret) {
  // The longest matching address wins (an extra source may live under the main source's host).
  return all(cfg, getSecret).filter((s) => s.baseUrl && href.startsWith(s.baseUrl + "/"))
    .sort((a, b) => b.baseUrl.length - a.baseUrl.length)[0] || null;
}

/** Sets the auth header a source expects, unless the request already carries one. */
function authorize(headers, source) {
  if (!source || !source.key) return;
  if (source.kind === "anthropic") {
    if (!headers["x-api-key"]) headers["x-api-key"] = source.key;
    if (!headers["anthropic-version"]) headers["anthropic-version"] = "2023-06-01";
  } else if (!/^Bearer\s+\S+/.test(headers.authorization || "")) headers.authorization = "Bearer " + source.key;
}

module.exports = { all, resolve, forUrl, authorize };
