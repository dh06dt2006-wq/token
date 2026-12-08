// Bridge to the native iOS/macOS shell (apple/). In the browser every call is a no-op.
export const NATIVE = location.protocol === "fptchat:";
export const PLATFORM = !NATIVE ? "web" : /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? "macos" : "ios";

/** Calls WebCoordinator.handle(action:) in Swift and resolves with its reply. */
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
