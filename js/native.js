// Bridge to the native shells: iOS/macOS (apple/) and Windows (desktop/, Electron).
// In the browser every call is a no-op.
export const NATIVE = location.protocol === "fptchat:";
export const PLATFORM = !NATIVE ? "web"
  : /Electron\//.test(navigator.userAgent) ? "windows"
  : /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? "macos" : "ios";
/** Dictation through the native shell (SFSpeechRecognizer); Windows uses the STT model instead. */
export const NATIVE_DICTATION = NATIVE && PLATFORM !== "windows";

/** Calls the shell (WebCoordinator.handle in Swift, handle() in desktop/main.js) and resolves with its reply. */
export function native(action, data = {}) {
  if (!NATIVE) return Promise.resolve(null);
  return window.webkit.messageHandlers.native.postMessage({ action, ...data });
}

/** Swift pushes events with window.__native.emit(name, payload). */
window.__native = {
  emit(name, payload) {
    window.dispatchEvent(new CustomEvent("native:" + name, { detail: payload }));
  },
};
export const onNative = (name, fn) => window.addEventListener("native:" + name, (e) => fn(e.detail));

export function haptic(kind = "light") {
  if (NATIVE && PLATFORM === "ios") native("haptic", { kind }).catch(() => {});
}
