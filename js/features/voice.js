// Voice: read answers aloud (speechSynthesis) and dictation (Web Speech API, native SFSpeechRecognizer,
// or an FPT speech-to-text model via /audio/transcriptions).
import { settings } from "../state.js";
import { NATIVE_DICTATION, PLATFORM, native, onNative } from "../native.js";
import { transcribe } from "../api.js";
import { toPlainText } from "../markdown.js";
import { toast } from "../ui.js";
import { normalizeVi, chunkForSpeech, looksVietnamese, viVoices } from "./vi-speech.js";

let speakingBtn = null;
let session = 0; // bumps on every new speak()/stopSpeaking(), so an old queue stops itself

/** Voices load asynchronously in most browsers. */
export function getVoices() {
  const synth = window.speechSynthesis;
  if (!synth) return Promise.resolve([]);
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(synth.getVoices());
    synth.addEventListener?.("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

/** The voice to use for a language: the one picked in Settings, else the best one on this device. */
export async function pickVoice(lang) {
  const voices = await getVoices();
  if (lang.startsWith("vi")) {
    const list = viVoices(voices);
    return list.find((v) => v.name === settings.ttsVoice) || list[0] || null;
  }
  return voices.find((v) => v.lang.replace("_", "-").startsWith(lang)) || voices.find((v) => v.lang.startsWith(lang.slice(0, 2))) || null;
}

export function stopSpeaking() {
  session++;
  window.speechSynthesis?.cancel();
  speakingBtn?.classList.remove("on");
  speakingBtn = null;
}

export const isSpeaking = () => !!window.speechSynthesis?.speaking;

/**
 * Reads text aloud in natural Vietnamese (numbers, dates, money… spelled out) and resolves when done
 * (or stopped). Tapping the same button again stops it.
 */
export async function speak(markdown, btn, { plain = false } = {}) {
  const synth = window.speechSynthesis;
  if (!synth) { toast("Thiết bị không hỗ trợ đọc văn bản"); return; }
  if (synth.speaking || speakingBtn) {
    const was = speakingBtn;
    stopSpeaking();
    if (btn && was === btn) return;
  }
  const id = ++session;
  const raw = plain ? String(markdown) : toPlainText(String(markdown).replace(/<think>[\s\S]*?(<\/think>|$)/, ""));
  const vi = looksVietnamese(raw) || (!/[a-z]{4,}/i.test(raw.replace(/\d/g, "")) && (settings.voiceLang || "vi-VN").startsWith("vi"));
  const lang = vi ? "vi-VN" : "en-US";
  const text = vi ? normalizeVi(raw) : raw;
  const voice = await pickVoice(lang);
  if (vi && !voice && !warnedNoVoice) {
    warnedNoVoice = true;
    toast("Máy chưa có giọng tiếng Việt — xem Cài đặt → Giọng đọc để cài thêm.", 5000);
  }
  btn?.classList.add("on");
  speakingBtn = btn || null;
  for (const part of chunkForSpeech(text)) {
    if (id !== session) return;
    await new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = lang;
      if (voice) u.voice = voice;
      u.rate = Number(settings.ttsRate) || 1;
      u.pitch = Number(settings.ttsPitch) || 1;
      u.onend = u.onerror = () => resolve();
      synth.speak(u);
    });
  }
  if (id === session) { btn?.classList.remove("on"); speakingBtn = null; }
}
let warnedNoVoice = false;

// Electron exposes webkitSpeechRecognition but it has no speech service behind it.
const SR = PLATFORM === "windows" ? null : window.SpeechRecognition || window.webkitSpeechRecognition;

export const dictationAvailable = () => NATIVE_DICTATION || !!SR || (!!settings.sttModel && !!window.MediaRecorder && !!navigator.mediaDevices);

let active = null; // { stop() }
let nativeCb = null; // callbacks for the current native dictation session
onNative("dictation", ({ text, final }) => nativeCb?.onText(text, final));
onNative("dictationEnd", () => { active = null; nativeCb?.onState(false); nativeCb = null; });

export const isDictating = () => !!active;
/** True when speech is recorded and transcribed afterwards (no live transcript). */
export const usesRecorder = () => !NATIVE_DICTATION && !SR;
export function stopDictation() { active?.stop(); }

/**
 * Stops after `silenceMs` without new words (once something was said), or after `idleMs` with nothing
 * said at all. Used by voice conversation; plain dictation keeps going until the user taps again.
 */
function silenceWatch(silenceMs, idleMs = 9000) {
  let timer = 0, heard = false;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => active?.stop(), heard ? silenceMs : idleMs); };
  return { start: arm, heard: () => { heard = true; arm(); }, clear: () => clearTimeout(timer) };
}

/** Toggle dictation. onText(text, isFinal) receives the running transcript. */
export async function toggleDictation(onText, onState, { silenceMs = 0 } = {}) {
  if (active) { active.stop(); return; }
  const watch = silenceMs ? silenceWatch(silenceMs) : null;
  if (watch) {
    const t = onText, st = onState;
    onText = (text, final) => { if (text && !final) watch.heard(); t(text, final); };
    onState = (on) => { if (on) watch.start(); else watch.clear(); st(on); };
  }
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
    rec.onerror = (e) => { if (!/no-speech|aborted/.test(e.error)) toast("Lỗi nhận giọng nói: " + e.error); };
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
      onText("", true);
    }
  };
  mr.start();
  let audio = null;
  active = { stop: () => { audio?.close().catch(() => {}); if (mr.state !== "inactive") mr.stop(); } };
  onState(true);
  // No live transcript here, so silence is detected from the microphone level.
  if (watch && window.AudioContext) {
    audio = new AudioContext();
    const an = audio.createAnalyser();
    an.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    let floor = 0.01;
    const tick = () => {
      if (!active || audio.state === "closed") return;
      an.getFloatTimeDomainData(buf);
      const rms = Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length);
      if (rms > Math.max(0.02, floor * 3)) watch.heard();
      else floor = floor * 0.95 + rms * 0.05;
      setTimeout(tick, 100);
    };
    tick();
  }
}

/** Settings → Giọng đọc: Vietnamese voice, speed, pitch, preview, how to install a voice. */
export async function openVoiceSettings() {
  const { el, openSheet } = await import("../ui.js");
  const { saveSettings } = await import("../state.js");
  const box = el("div", { class: "stack" });
  const voices = viVoices(await getVoices());
  const sel = el("select", { class: "field" },
    el("option", { value: "", text: voices.length ? `Tự chọn giọng tốt nhất (${voices[0].name})` : "Tự chọn" }),
    ...voices.map((v) => el("option", { value: v.name, text: `${v.name}${v.localService ? "" : " · trực tuyến"}`, selected: settings.ttsVoice === v.name })));
  const out = (v) => el("output", { text: Number(v).toFixed(1) + "×" });
  const rateOut = out(settings.ttsRate || 1), pitchOut = out(settings.ttsPitch || 1);
  const rate = el("input", { type: "range", min: 0.6, max: 1.6, step: 0.1, value: settings.ttsRate || 1, oninput: (e) => (rateOut.textContent = Number(e.target.value).toFixed(1) + "×") });
  const pitch = el("input", { type: "range", min: 0.6, max: 1.6, step: 0.1, value: settings.ttsPitch || 1, oninput: (e) => (pitchOut.textContent = Number(e.target.value).toFixed(1) + "×") });
  const save = () => {
    settings.ttsVoice = sel.value;
    settings.ttsRate = Number(rate.value);
    settings.ttsPitch = Number(pitch.value);
    saveSettings();
  };
  sel.onchange = rate.onchange = pitch.onchange = save;
  const sample = "Xin chào! Hôm nay là ngày 09/12/2026, giá vàng tăng 1,5% lên 85.500.000đ/lượng. Gọi 0912 345 678 để biết thêm chi tiết tại TP.HCM.";
  const how = {
    windows: "Windows: Settings → Time & language → Language & region → Add a language → Tiếng Việt (chọn Text-to-speech), rồi khởi động lại app. Giọng “Microsoft An”, hoặc giọng Natural “HoaiMy/NamMinh” trong Microsoft Edge.",
    ios: "iPhone/iPad: Cài đặt → Trợ năng → Nội dung được đọc → Giọng nói → Tiếng Việt → tải giọng “Linh” (bản Nâng cao nghe tự nhiên hơn).",
    macos: "Mac: Cài đặt hệ thống → Trợ năng → Nội dung được đọc → Giọng hệ thống → Quản lý giọng → Tiếng Việt → Linh.",
    web: /Android/.test(navigator.userAgent) ? "Android: Cài đặt → Hệ thống → Ngôn ngữ → Đầu ra chuyển văn bản thành giọng nói → Dịch vụ của Google → tải dữ liệu tiếng Việt." : "Trình duyệt dùng giọng của hệ điều hành. Microsoft Edge có sẵn giọng tiếng Việt tự nhiên (HoaiMy, NamMinh); Chrome có “Google Tiếng Việt”.",
  }[PLATFORM] || "";
  box.append(
    el("p", { class: "muted small", text: "Đọc to câu trả lời bằng giọng tiếng Việt có sẵn trên máy (miễn phí, không gửi dữ liệu đi). App tự đọc đúng số, tiền, ngày giờ, phần trăm, số điện thoại và các chữ viết tắt thông dụng." }),
    voices.length ? null : el("p", { class: "err small", text: "⚠️ Máy này chưa có giọng tiếng Việt." }),
    el("label", { class: "stack" }, el("span", { text: "Giọng" }), sel),
    el("label", {}, "Tốc độ ", rateOut, rate),
    el("label", {}, "Cao độ ", pitchOut, pitch),
    el("div", { class: "row wrap" },
      el("button", { class: "btn primary", type: "button", text: "▶ Nghe thử", onclick: (e) => { save(); speak(sample, e.currentTarget, { plain: true }); } }),
      el("button", { class: "btn ghost", type: "button", text: "■ Dừng", onclick: stopSpeaking })),
    el("details", {}, el("summary", { text: "Văn bản thực sự được đọc" }), el("p", { class: "muted small", text: normalizeVi(sample) })),
    el("h3", { text: "Cài thêm giọng tiếng Việt" }),
    el("p", { class: "muted small", text: how }));
  openSheet("Giọng đọc", box, { onClose: () => { save(); stopSpeaking(); } });
}
