// Settings the shell keeps outside the page: secrets (encrypted with Windows DPAPI through
// safeStorage, like the Keychain in the Apple apps) and a little config.
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { app, safeStorage } = require("electron");

const file = (name) => path.join(app.getPath("userData"), name);

function readJson(name) {
  try { return JSON.parse(fs.readFileSync(file(name), "utf8")); } catch { return {}; }
}

function writeJson(name, data) {
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  const tmp = file(name) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file(name));
}

function getSecret(name) {
  const entry = readJson("secrets.json")[name];
  if (!entry) return null;
  try {
    return entry.enc ? safeStorage.decryptString(Buffer.from(entry.enc, "base64")) : entry.plain ?? null;
  } catch {
    return null;
  }
}

function setSecret(name, value) {
  const all = readJson("secrets.json");
  if (value == null || value === "") delete all[name];
  // Without OS encryption (some Linux setups) the value is stored as is, in the user's profile only.
  else all[name] = safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(String(value)).toString("base64") } : { plain: String(value) };
  writeJson("secrets.json", all);
}

const DEFAULT_BASE = "https://token-api.fpt.ai/v1";

function getConfig() {
  const c = readJson("config.json");
  return { ...c, baseUrl: c.baseUrl || DEFAULT_BASE };
}

function setConfig(patch) {
  const c = readJson("config.json");
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) c[k] = v;
  writeJson("config.json", c);
}

module.exports = { getSecret, setSecret, getConfig, setConfig };
