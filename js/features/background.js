// iPhone/iPad app: keep an answer running while Luna is in the background.
//  • While something is being generated, the page plays a silent looping sound and Swift
//    (KeepAwake.swift) sets a background-capable audio session that mixes with other audio:
//    iOS then keeps the app and this web view running when the phone is locked.
//  • If iOS suspends us anyway, Swift hands the rest of the answer to a background download
//    (Handoff.swift); its result is picked up here and joined onto the cut-off answer.
//  • A notification says when an answer finished while Luna was not on screen.
import { settings } from "../state.js";
import { NATIVE, PLATFORM, native, onNative } from "../native.js";

export const IOS_APP = NATIVE && PLATFORM === "ios";
const MAX_MS = 30 * 60_000; // never hold the phone awake longer than this for one piece of work

const holds = new Map(); // token -> timeout
let audio = null;
let seq = 0;

/** A one-second silent WAV (8 kHz, 16-bit mono). */
function silentWav() {
  const n = 8000, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

function start() {
  native("keepAwake", { on: true }).catch(() => {});
  audio ||= Object.assign(document.createElement("audio"), { loop: true, src: silentWav(), preload: "auto", id: "keepAwakeAudio" });
  audio.setAttribute("playsinline", "");
  audio.play().catch(() => {});
}

function stop() {
  audio?.pause();
  native("keepAwake", { on: false }).catch(() => {});
}

/** Keep Luna running until the returned function is called. No-op outside the iPhone app. */
export function holdAwake() {
  if (!IOS_APP || settings.bgKeepAlive === false) return () => {};
  const token = ++seq;
  if (!holds.size) start();
  holds.set(token, setTimeout(release, MAX_MS));
  function release() {
    if (!holds.has(token)) return;
    clearTimeout(holds.get(token));
    holds.delete(token);
    if (!holds.size) stop();
  }
  return release;
}

export const keptAwake = () => holds.size > 0;

/** Tell the user an answer is ready when Luna is not on screen (iPhone app). */
export function notifyIfHidden(conv, node) {
  if (!IOS_APP || !document.hidden || !node) return;
  const text = node.error || (node.content || "").replace(/^\s*<think>[\s\S]*?(<\/think>|$)/, "").trim();
  native("notify", {
    title: node.error ? "Luna chưa trả lời xong" : "Luna đã trả lời xong",
    body: ((conv?.title ? conv.title + ": " : "") + text).slice(0, 180),
  }).catch(() => {});
}

/** Join `partial + rest` onto `content`, which may hold only part of `partial`. */
export function joinHandoff(content, partial, rest) {
  let k = Math.min(content.length, partial.length);
  while (k > 0 && !content.endsWith(partial.slice(0, k))) k--;
  return content + partial.slice(k) + rest;
}

/** Answers iOS finished for us while Luna was suspended. */
async function takeHandoffs() {
  await applyHandoffs((await native("takeHandoffs").catch(() => null)) || []);
}

/** Join each finished answer onto its cut-off node, then commit/notify as a normal turn end would. */
export async function applyHandoffs(results) {
  if (!results.length) return;
  const { data, put } = await import("../store.js");
  const { finishHandoff } = await import("../chat.js");
  for (const r of results) {
    const conv = data.convs.find((c) => c.id === r.conv);
    const node = conv?.nodes?.[r.node];
    if (!node) continue;
    node.content = joinHandoff(node.content || "", r.partial || "", r.rest || "");
    delete node.error;
    delete node.stopped;
    if (r.error) {
      node.finish = "interrupted";
      node.notice = `⚠️ ${r.error} Bấm Tiếp tục hoặc Tạo lại.`;
    } else {
      node.finish = r.finish || "stop";
      node.notice = node.steps?.some((s) => s.status === "running")
        ? "Câu trả lời được hoàn tất khi Luna ở nền; các bước công cụ còn lại chưa chạy — bấm Tạo lại nếu cần."
        : undefined;
      if (!node.notice) delete node.notice;
      for (const s of node.steps || []) if (s.status === "running") s.status = "error";
    }
    node.handoff = true;
    conv.updated = Date.now();
    await finishHandoff(conv, node);
    await put("convs", conv);
  }
  document.dispatchEvent(new Event("convs-change"));
}

export function initBackground() {
  if (!IOS_APP) return;
  takeHandoffs();
  onNative("handoffResults", takeHandoffs);
  onNative("keepAwakeResume", () => { if (holds.size) audio?.play().catch(() => {}); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") takeHandoffs();
    else if (holds.size) audio?.play().catch(() => {}); // make sure it is playing as we leave
  });
}
