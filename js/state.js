// App settings (small, kept in localStorage; the API key lives in the Keychain on iOS/macOS)
// and shared runtime state.
import { NATIVE, native } from "./native.js";
import { vaultOn, unlocked, saveSecrets, loadSecretsFromVault } from "./features/vault.js";

export const DEFAULT_BASE = "https://token-api.fpt.ai/v1";
const KEY = "fptchat.settings";

export const settings = Object.assign(
  {
    apiKey: "",
    baseUrl: DEFAULT_BASE,
    system: "",
    temperature: 0.7,
    maxTokens: "",
    enterToSend: false,
    model: "",
    // features
    autoTitle: true,
    titleModel: "",
    styleId: "normal",
    memoryOn: true,
    toolsOn: true,
    tavilyKey: "",
    fetchProxy: "",
    imageModel: "",
    sttModel: "",
    voiceLang: "vi-VN",
    ttsVoice: "", // read-aloud voice name ("" = best Vietnamese voice on this device)
    ttsRate: 1,
    ttsPitch: 1,
    allowedModels: [], // chat models that may be used ("" / [] = any)
    allowedStrict: false, // also restrict image / speech-to-text models
    adminPin: "", // {salt, hash} JSON of the admin code that locks model list and limits
    quota: null, // {kind: "tokens"|"vnd", limit, block}
    workspaceId: "",
    skills: [],
    compareModel: "",
    notifyOn: false,
    lockOn: false,
    haptics: true,
  },
  JSON.parse(localStorage.getItem(KEY) || "{}")
);

export function saveSettings() {
  const copy = { ...settings };
  if (NATIVE) {
    // Never keep secrets in web storage inside the native app.
    native("setSecret", { name: "apiKey", value: settings.apiKey }).catch(() => {});
    native("setSecret", { name: "tavilyKey", value: settings.tavilyKey }).catch(() => {});
    delete copy.apiKey;
    delete copy.tavilyKey;
    native("syncConfig", { baseUrl: settings.baseUrl, lockOn: settings.lockOn, haptics: settings.haptics, allowedModels: settings.allowedModels || [] }).catch(() => {});
  } else if (vaultOn() && unlocked()) {
    // Web version with a data password: API keys are stored encrypted, not in plain localStorage.
    saveSecrets({ apiKey: settings.apiKey, tavilyKey: settings.tavilyKey });
    delete copy.apiKey;
    delete copy.tavilyKey;
  }
  localStorage.setItem(KEY, JSON.stringify(copy));
}

/** In the native app, load secrets from the Keychain (migrating any old localStorage copy). */
export async function loadSecrets() {
  if (!NATIVE) {
    if (vaultOn() && unlocked()) Object.assign(settings, Object.fromEntries(Object.entries(await loadSecretsFromVault()).filter(([, v]) => v)));
    return;
  }
  for (const name of ["apiKey", "tavilyKey"]) {
    const v = await native("getSecret", { name }).catch(() => null);
    if (v) settings[name] = v;
  }
  saveSettings();
}

export const state = {
  current: null, // active conversation
  projectId: null, // sidebar project filter / new chats go here
  controller: null, // AbortController while generating
  researchOn: false, // composer 🔬 chip: next message runs deep research
  voiceMode: false, // voice conversation overlay is open
  pendingImages: [], // data URLs
  pendingFiles: [], // {name, text, size}
  models: JSON.parse(localStorage.getItem("fptchat.models") || "[]"),
};

/** Per-model capabilities learned at runtime (e.g. a model that rejects `tools`). */
const caps = JSON.parse(localStorage.getItem("fptchat.caps") || "{}");
export const getCap = (model, k) => caps[model]?.[k];
export function setCap(model, k, v) {
  (caps[model] ||= {})[k] = v;
  localStorage.setItem("fptchat.caps", JSON.stringify(caps));
}
