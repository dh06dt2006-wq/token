// Service worker: caches the app shell so it opens instantly / offline. API calls always go to network.
const CACHE = "fptchat-v13";
const SHELL = [
  "./", "index.html", "artifact.html", "sandbox.html", "style.css", "app.js", "manifest.webmanifest",
  "js/ui.js", "js/native.js", "js/state.js", "js/store.js", "js/tree.js", "js/api.js", "js/agent.js", "js/tools.js",
  "js/markdown.js", "js/chat.js", "js/models.js", "js/sidebar.js", "js/settings.js",
  "js/features/artifacts.js", "js/features/files.js", "js/features/memory.js", "js/features/projects.js",
  "js/features/prompts.js", "js/features/scheduler.js", "js/features/styles.js", "js/features/voice.js",
  "js/remote-env.js", "js/features/workspace.js", "js/features/sheets.js", "js/features/skills.js", "js/features/sandbox.js",
  "js/features/mcp.js", "js/features/remote.js", "js/features/guard.js", "js/features/vault.js",
  "js/features/vi-speech.js", "js/features/policy.js", "js/features/usage.js", "js/features/voicechat.js", "js/features/research.js",
  "js/features/share.js", "js/features/canvas.js", "js/features/find.js",
  "js/providers.js", "js/anthropic.js", "js/features/sources.js", "js/features/subagents.js", "js/features/github.js", "js/features/background.js", "js/features/sync.js",
  "vendor/hljs/highlight.min.js", "vendor/hljs/github.min.css", "vendor/hljs/github-dark.min.css",
  "vendor/katex/katex.min.js", "vendor/katex/katex.min.css",
  "icons/icon.svg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
];
// pdf.js, mermaid and KaTeX fonts are large: cached on first use instead of up front.

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // never touch API traffic
  // Network-first so updates show up; fall back to cache offline.
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return r;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
  );
});
