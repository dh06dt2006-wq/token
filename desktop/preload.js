// Gives the page the same bridge as the Apple apps' WKWebView:
// window.webkit.messageHandlers.native.postMessage({action, …}) → Promise of the reply.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("webkit", {
  messageHandlers: {
    native: {
      // Strip Electron's "Error invoking remote method…" prefix so the page sees our message.
      postMessage: (msg) => ipcRenderer.invoke("native", msg).catch((e) => {
        throw new Error(String(e && e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ""));
      }),
    },
  },
});
