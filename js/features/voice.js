// Voice: read answers aloud (speechSynthesis) and dictation (Web Speech API, native SFSpeechRecognizer,
// or an FPT speech-to-text model via /audio/transcriptions).
import { settings } from "../state.js";
import { NATIVE_DICTATION, PLATFORM, native, onNative } from "../native.js";
import { transcribe } from "../api.js";
import { toPlainText } from "../markdown.js";
import { toast } from "../ui.js";

let speakingBtn = null;

export function speak(markdown, btn) {
  const synth = window.speechSynthesis;
  if (!synth) return toast("Thiết bị không hỗ trợ đọc văn bản");
  if (synth.speaking) {
    synth.cancel();
    const was = speakingBtn;
    speakingBtn?.classList.remove("on");
    speakingBtn = null;
    if (was === btn) return;
  }
  const text = toPlainText(markdown);
  const u = new SpeechSynthesisUtterance(text);
  u.lang = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i.test(text) ? "vi-VN" : "en-US";
  const voice = synth.getVoices().find((v) => v.lang.replace("_", "-").startsWith(u.lang));
  if (voice) u.voice = voice;
  u.onend = u.onerror = () => { btn?.classList.remove("on"); speakingBtn = null; };
  btn?.classList.add("on");
  speakingBtn = btn;
  synth.speak(u);
}

// Electron exposes webkitSpeechRecognition but it has no speech service behind it.
const SR = PLATFORM === "windows" ? null : window.SpeechRecognition || window.webkitSpeechRecognition;

export const dictationAvailable = () => NATIVE_DICTATION || !!SR || (!!settings.sttModel && !!window.MediaRecorder && !!navigator.mediaDevices);

let active = null; // { stop() }
let nativeCb = null; // callbacks for the current native dictation session
onNative("dictation", ({ text, final }) => nativeCb?.onText(text, final));
onNative("dictationEnd", () => { active = null; nativeCb?.onState(false); nativeCb = null; });

/** Toggle dictation. onText(text, isFinal) receives the running transcript. */
export async function toggleDictation(onText, onState) {
  if (active) { active.stop(); return; }
  if (NATIVE_DICTATION) {
    nativeCb = { onText, onState };
    const ok = await native("dictateStart", { lang: settings.voiceLang || "vi-VN" }).catch((e) => { toast(String(e.message || e)); return false; });
    if (!ok) { nativeCb = null; return onState(false); }
    active = { stop: () => native("dictateStop") };
    onState(true);
    return;
  }
  if (SR) {
    const rec = new SR();
    rec.lang = settings.voiceLang || "vi-VN";
    rec.interimResults = true;
    rec.continuous = true;
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      onText(finalText + interim, false);
    };
    rec.onerror = (e) => toast("Lỗi nhận giọng nói: " + e.error);
    rec.onend = () => { active = null; onState(false); onText(finalText, true); };
    rec.start();
    active = { stop: () => rec.stop() };
    onState(true);
    return;
  }
  // Record and send to an STT model
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const chunks = [];
  const mr = new MediaRecorder(stream);
  mr.ondataavailable = (e) => chunks.push(e.data);
  mr.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    active = null;
    onState(false);
    try {
      toast("Đang chuyển giọng nói thành chữ…");
      onText(await transcribe(new Blob(chunks, { type: mr.mimeType })), true);
    } catch (e) {
      toast(e.message, 4000);
    }
  };
  mr.start();
  active = { stop: () => mr.stop() };
  onState(true);
}
