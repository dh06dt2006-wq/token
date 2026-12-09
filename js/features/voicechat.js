// Voice conversation: listen → (silence) → send → read the answer aloud → listen again, hands-free.
// Messages are ordinary chat turns, so the conversation stays in the history afterwards.
import { state } from "../state.js";
import { el, toast } from "../ui.js";
import { splitThinking } from "../agent.js";
import { toPlainText } from "../markdown.js";
import { speak, stopSpeaking, toggleDictation, stopDictation, isDictating, usesRecorder } from "./voice.js";

const SILENCE_MS = 1500;
let ui = null;

const PHASES = {
  listen: "Đang nghe…",
  think: "Đang nghĩ…",
  speak: "Đang nói — chạm để ngắt",
  idle: "Chạm vào vòng tròn để nói",
};

function setPhase(p, caption) {
  if (!ui) return;
  ui.box.dataset.phase = p;
  ui.status.textContent = PHASES[p];
  if (caption !== undefined) ui.caption.textContent = caption;
}

/** One listening turn; resolves with the final transcript ("" if nothing was said). */
function listenOnce() {
  return new Promise((resolve) => {
    let last = "", done = false;
    const finish = (t) => { if (!done) { done = true; resolve((t || "").trim()); } };
    toggleDictation(
      (text, final) => { last = text; if (ui && text) ui.caption.textContent = text; if (final) finish(text); },
      (on) => { if (!on) setTimeout(() => finish(last), usesRecorder() ? 30000 : 500); },
      { silenceMs: SILENCE_MS },
    ).catch((e) => { toast(String(e.message || e), 4000); finish(""); });
  });
}

let waitTap = null;
const tapped = () => new Promise((r) => (waitTap = r));

async function loop() {
  const { send } = await import("../chat.js");
  let misses = 0;
  while (state.voiceMode) {
    setPhase("listen", "");
    const text = await listenOnce();
    if (!state.voiceMode) break;
    if (!text) {
      if (++misses >= 2) { setPhase("idle", ""); await tapped(); misses = 0; }
      continue;
    }
    misses = 0;
    setPhase("think", text);
    let node;
    try { node = await send(text, { research: false }); } catch (e) { node = { error: e.message }; }
    if (!state.voiceMode) break;
    if (!node) { end(); return; } // send() refused (no key, no model…) and already said why
    if (node.error) { setPhase("idle", node.error); await tapped(); continue; }
    if (node.stopped) continue;
    const answer = splitThinking(node.content).answer;
    setPhase("speak", toPlainText(answer).slice(0, 400));
    await speak(answer);
  }
}

export function startVoiceChat() {
  if (state.voiceMode) return;
  if (!window.speechSynthesis) return toast("Thiết bị không hỗ trợ đọc văn bản");
  state.voiceMode = true;
  const orb = el("button", { class: "vc-orb", "aria-label": "Nói / ngắt" }, el("span"));
  const status = el("p", { class: "vc-status", role: "status" });
  const caption = el("p", { class: "vc-caption" });
  const box = el("div", { class: "vc-overlay", role: "dialog", "aria-modal": "true", "aria-label": "Hội thoại bằng giọng nói" },
    el("div", { class: "vc-center" }, orb, status, caption),
    el("div", { class: "row vc-actions" },
      el("button", { class: "btn ghost", text: "Kết thúc", onclick: end })));
  orb.onclick = () => {
    const p = box.dataset.phase;
    if (p === "speak") stopSpeaking();
    else if (p === "listen" && isDictating()) stopDictation();
    else if (p === "think") state.controller?.abort();
    else if (p === "idle") waitTap?.();
  };
  const onKey = (e) => { if (e.key === "Escape") end(); };
  document.addEventListener("keydown", onKey);
  document.body.append(box);
  ui = { box, status, caption, onKey };
  orb.focus();
  loop().catch((e) => { toast(e.message, 4000); end(); });
}

export function end() {
  if (!state.voiceMode) return;
  state.voiceMode = false;
  stopDictation();
  stopSpeaking();
  waitTap?.();
  if (ui) { document.removeEventListener("keydown", ui.onKey); ui.box.remove(); ui = null; }
}
