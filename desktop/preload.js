// Gives the page the same bridge as the Apple apps' WKWebView:
// window.webkit.messageHandlers.native.postMessage({action, …}) → Promise of the reply.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("webkit", {
  messageHandlers: {
    native: {
      postMessage: (msg) => ipcRenderer.invoke("native", msg),
    },
  },
});
