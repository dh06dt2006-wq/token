// Luna — boot. The app is plain ES modules (no build step); see js/.
import { settings, state, loadSecrets } from "./js/state.js";
import { initStore, findConv } from "./js/store.js";
import { $, loadScript, loadCss, toast } from "./js/ui.js";
import { NATIVE, native, onNative } from "./js/native.js";
import { initChat, openConv, newChat, renderMessages, send } from "./js/chat.js";
import { initSidebar, renderSidebar } from "./js/sidebar.js";
import { openSettings } from "./js/settings.js";
import { openModelSheet, updateModelLabels, loadModels } from "./js/models.js";
import { initArtifacts } from "./js/features/artifacts.js";
import { initScheduler } from "./js/features/scheduler.js";
import { initBackground } from "./js/features/background.js";
import { initSync } from "./js/features/sync.js";
import { initWorkspace } from "./js/features/workspace.js";
import { initSkills } from "./js/features/skills.js";
import { initRemote } from "./js/features/remote.js";
import { REMOTE, remoteInfo } from "./js/remote-env.js";
import { renderAttachments } from "./js/features/files.js";
import { startIdleLock } from "./js/features/vault.js";

function setGreeting() {
  const h = new Date().getHours();
  $("#greeting").textContent = h < 11 ? "Chào buổi sáng" : h < 14 ? "Chào buổi trưa" : h < 18 ? "Chào buổi chiều" : "Chào buổi tối";
}

/** Syntax highlighting + math are optional enhancers: load after first paint, then re-render. */
async function loadEnhancers() {
  loadCss("vendor/hljs/github.min.css", "(prefers-color-scheme: light)");
  loadCss("vendor/hljs/github-dark.min.css", "(prefers-color-scheme: dark)");
  loadCss("vendor/katex/katex.min.css");
  await Promise.allSettled([loadScript("vendor/hljs/highlight.min.js"), loadScript("vendor/katex/katex.min.js")]);
  renderMessages();
}

async function boot() {
  try {
    await initStore();
  } catch (e) {
    toast(REMOTE ? "Không kết nối được tới máy tính: " + e.message : "Không mở được bộ nhớ trình duyệt: " + e.message, 6000);
  }
  if (REMOTE && !settings.model && remoteInfo.model) settings.model = remoteInfo.model;
  await loadSecrets();
  startIdleLock();
  setGreeting();
  updateModelLabels();
  initSidebar();
  initChat();
  initArtifacts();
  $("#openSettings").onclick = openSettings;
  $("#modelBtn").onclick = () => openModelSheet();
  $("#newChat").onclick = newChat;

  const id = location.hash.slice(1);
  if (id && findConv(id)) openConv(id);
  else newChat();
  renderSidebar();
  initScheduler();
  initBackground();
  initSync();
  initWorkspace();
  initSkills();
  initRemote();
  loadEnhancers();

  if (!settings.apiKey && !REMOTE) setTimeout(openSettings, 300); // remote: the computer's key is used
  else loadModels(false);

  // Native shell events: shared content (Share Extension / Siri / Shortcuts) and the quick-ask hotkey.
  onNative("compose", ({ text, send: autoSend, images }) => {
    newChat();
    if (images?.length) {
      state.pendingImages.push(...images);
      renderAttachments();
    }
    $("#input").value = text || "";
    $("#input").dispatchEvent(new Event("input"));
    if (autoSend && (text || images?.length)) send();
    else $("#input").focus();
  });
  onNative("newChat", () => { newChat(); $("#input").focus(); });
  onNative("openSettings", openSettings);
  if (NATIVE) native("ready").catch(() => {});

  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

boot();
