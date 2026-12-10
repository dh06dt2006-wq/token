// Luna for Windows: an Electron shell around the shared web app (../index.html, ../js, …).
// It mirrors the iOS/macOS shell (apple/): the page is served at fptchat://app/…, API calls go
// through fptchat://app/__proxy__ (so CORS never matters), and the page talks to us through the
// same bridge, window.webkit.messageHandlers.native.postMessage({action, …}), set up in preload.js.
"use strict";
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const {
  app, BrowserWindow, protocol, net, ipcMain, clipboard, dialog, Notification,
  Tray, Menu, globalShortcut, shell, nativeImage, session,
} = require("electron");

const SCHEME = "fptchat";
const START_URL = "fptchat://app/index.html";
const DEEP_LINK = "fptchat-app";

// Test hooks (other data folder, auto-answered dialogs…) only exist in a development checkout: an
// installed app ignores these environment variables, so nobody can use them to change its behaviour.
const DEV = !app.isPackaged;
const devEnv = (name) => (DEV ? process.env[name] : undefined);
if (devEnv("FPTCHAT_USER_DATA")) app.setPath("userData", devEnv("FPTCHAT_USER_DATA"));
else {
  // The app used to be called "FPT Chat": keep using that data folder (chats, keys, tasks) if it exists.
  const legacy = path.join(app.getPath("appData"), "FPT Chat");
  if (fs.existsSync(legacy)) app.setPath("userData", legacy);
}

const store = require("./store");
const tasks = require("./tasks");
const fsops = require("./fsops");
const mcp = require("./mcp");
const remote = require("./remote");
const sources = require("./sources");

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const WEB_ROOT = path.resolve(
  devEnv("FPTCHAT_WEB_ROOT") || (app.isPackaged ? path.join(process.resourcesPath, "web") : path.join(__dirname, "..")),
);
const ICON = path.join(WEB_ROOT, "icons", "icon-512.png");

let win = null;
let tray = null;
let quitting = false;
let pageReady = false;
const pending = []; // events waiting for the page to boot

// ---------- single instance + deep links (fptchat-app://ask?q=…&send=1, fptchat-app://new) ----------

if (!devEnv("FPTCHAT_ALLOW_MULTI") && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    showWindow();
    const link = argv.find((a) => a.startsWith(DEEP_LINK + "://"));
    if (link) handleDeepLink(link);
  });
}

function handleDeepLink(raw) {
  let url;
  try { url = new URL(raw); } catch { return; }
  const q = (url.searchParams.get("q") || "").slice(0, 20000);
  // Any web page can open a fptchat-app:// link, so it only fills in the box: the user decides
  // whether to send it (send=1 is ignored on purpose).
  if (url.hostname === "ask") emit("compose", { text: q, images: [], send: false });
  else emit("newChat");
}

// ---------- events to the page: window.__native.emit(name, payload) ----------

function emit(name, payload = {}) {
  if (!win || !pageReady) { pending.push([name, payload]); return; }
  win.webContents
    .executeJavaScript(`window.__native && window.__native.emit(${JSON.stringify(name)}, ${JSON.stringify(payload)})`)
    .catch(() => {});
}

// ---------- fptchat:// — static files + API proxy ----------

const MIME = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", webmanifest: "application/json", svg: "image/svg+xml",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf",
  wasm: "application/wasm", txt: "text/plain; charset=utf-8", map: "application/json",
};

const stashed = new Map(); // request bodies handed over by the page (same contract as the Swift shell)

function text(status, body) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

async function serveFile(url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.resolve(WEB_ROOT, "." + rel);
  if (file !== WEB_ROOT && !file.startsWith(WEB_ROOT + path.sep)) return text(404, "Not found");
  try {
    const data = await fs.promises.readFile(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    const headers = { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
    // On top of index.html's own policy: in this shell every request goes through fptchat://app
    // (the proxy), so the page itself may not contact any other server.
    if (rel === "/index.html") headers["Content-Security-Policy"] = "connect-src 'self' data: blob:";
    return new Response(data, { headers });
  } catch {
    return text(404, "Not found");
  }
}

/** https only, plus plain http to this machine (local model servers, tests). */
function allowedTarget(target) {
  let u;
  try { u = new URL(target); } catch { return null; }
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return u;
  return null;
}

async function proxy(req, url) {
  const target = allowedTarget(url.searchParams.get("u") || "");
  if (!target) return text(400, "Only https:// API URLs are allowed");
  const headers = {};
  for (const [k, v] of req.headers) {
    if (["authorization", "content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id",
      "x-api-key", "anthropic-version", "anthropic-beta", "anthropic-dangerous-direct-browser-access", "x-github-api-version"].includes(k.toLowerCase())) headers[k] = v;
  }
  let body;
  const bodyId = url.searchParams.get("b");
  if (bodyId) body = stashed.get(bodyId);
  if (bodyId) stashed.delete(bodyId);
  if (body == null && req.method !== "GET" && req.method !== "HEAD") {
    const buf = await req.arrayBuffer();
    if (buf.byteLength) body = Buffer.from(buf);
  }
  try {
    const res = await net.fetch(target.href, { method: req.method, headers, body, signal: req.signal });
    const out = new Headers();
    for (const [k, v] of res.headers) {
      // net.fetch already decoded the body, so these would be wrong for the page.
      if (!["content-encoding", "content-length", "transfer-encoding"].includes(k.toLowerCase())) out.set(k, v);
    }
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  } catch (e) {
    const why = String(e && e.message ? e.message : e);
    if (/CERT_|SSL|ERR_CERT|certificate/i.test(why + (e?.cause?.message || ""))) {
      return text(502, `Không mở được kết nối bảo mật tới ${target.host}: chứng chỉ của trang không hợp lệ hoặc đã bị mạng bạn đang dùng (tường lửa công ty/trường, Wi-Fi công cộng) thay thế — thường là mạng đang chặn trang này. Thử mạng khác hoặc hỏi quản trị mạng.`);
    }
    return text(502, `Không kết nối được tới ${target.host}: ` + why);
  }
}

function registerProtocol() {
  protocol.handle(SCHEME, (req) => {
    const url = new URL(req.url);
    if (url.hostname !== "app") return text(404, "Not found");
    return url.pathname === "/__proxy__" ? proxy(req, url) : serveFile(url);
  });
}

// ---------- bridge: window.webkit.messageHandlers.native.postMessage({action, …}) ----------

/** Only the app's own top-level page may use the bridge (never an artifact preview or other frame). */
function trustedSender(e) {
  const f = e.senderFrame;
  return !!f && !!win && e.sender === win.webContents && f === e.sender.mainFrame && f.url.startsWith(SCHEME + "://app/");
}

/**
 * Asks the person at this computer. Used before anything that runs programs or lets another device
 * in. Returns true only for an explicit "Cho phép".
 */
async function ask(title, detail, allowLabel = "Cho phép") {
  const auto = devEnv("FPTCHAT_AUTO_APPROVE"); // tests: "1" allows, "0" refuses
  if (auto !== undefined) return auto === "1";
  if (win) showWindow();
  const { response } = await dialog.showMessageBox(win || undefined, {
    type: "warning", title: "Luna", message: title, detail,
    buttons: ["Từ chối", allowLabel], defaultId: 0, cancelId: 0, noLink: true,
  });
  return response === 1;
}

/** stdio MCP servers run programs, so each exact command line is approved once on this computer. */
const mcpKey = (s) => crypto.createHash("sha256").update(JSON.stringify([String(s.command), String(s.args || ""), String(s.env || "")])).digest("hex");
const mcpApproved = (s) => (store.getConfig().mcpApproved || []).includes(mcpKey(s));
async function approveMcp(s) {
  if (mcpApproved(s)) return true;
  const ok = await ask("Cho phép chạy máy chủ MCP trên máy này?",
    `Máy chủ “${s.name || "MCP"}” sẽ chạy lệnh sau với quyền của bạn:\n\n${s.command} ${s.args || ""}` +
    (s.env ? `\n\nBiến môi trường: ${s.env}` : "") +
    "\n\nChỉ cho phép nếu bạn tự thêm máy chủ này và tin tưởng nó. Lệnh thay đổi sẽ phải duyệt lại.");
  if (ok) store.setConfig({ mcpApproved: [...new Set([...(store.getConfig().mcpApproved || []), mcpKey(s)])] });
  return ok;
}

async function handle(msg, sender) {
  const owner = BrowserWindow.fromWebContents(sender) || win;
  switch (msg && msg.action) {
    case "ready":
      pageReady = true;
      for (const [name, payload] of pending.splice(0)) emit(name, payload);
      return true;
    case "stashBody": {
      const id = crypto.randomUUID();
      stashed.set(id, String(msg.body ?? ""));
      return id;
    }
    case "copy":
      clipboard.writeText(String(msg.text ?? ""));
      return true;
    case "export": {
      const name = String(msg.filename || "export.json");
      const ext = path.extname(name).slice(1) || "txt";
      const { canceled, filePath } = await dialog.showSaveDialog(owner, {
        defaultPath: path.join(app.getPath("downloads"), name),
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }, { name: "Tất cả", extensions: ["*"] }],
      });
      if (canceled || !filePath) return false;
      if (msg.base64) await fs.promises.writeFile(filePath, Buffer.from(String(msg.base64), "base64"));
      else await fs.promises.writeFile(filePath, String(msg.text ?? ""), "utf8");
      return true;
    }
    case "getSecret":
      return store.getSecret(String(msg.name || ""));
    case "setSecret":
      store.setSecret(String(msg.name || ""), msg.value);
      return true;
    case "syncConfig":
      store.setConfig({
        baseUrl: msg.baseUrl,
        allowedModels: Array.isArray(msg.allowedModels) ? msg.allowedModels.map(String) : [],
        providers: Array.isArray(msg.providers) ? msg.providers.filter((p) => p && typeof p.id === "string" && typeof p.baseUrl === "string")
          .map((p) => ({ id: p.id, name: String(p.name || ""), baseUrl: p.baseUrl, kind: p.kind === "anthropic" ? "anthropic" : "openai", enabled: p.enabled !== false })) : undefined,
      });
      return true;
    case "haptic":
      return true;
    case "notify":
      notify(String(msg.title || "Luna"), String(msg.body || ""));
      return true;
    case "print":
      owner.webContents.print({}, () => {});
      return true;
    case "dictateStart": // the page records audio itself and uses the speech-to-text model instead
      return false;
    case "dictateStop":
      return true;
    case "syncTasks":
      tasks.sync(Array.isArray(msg.tasks) ? msg.tasks : []);
      tasks.runDue();
      return true;
    case "takeResults":
      return tasks.takeResults();
    case "fsPick": {
      const { canceled, filePaths } = devEnv("FPTCHAT_PICK_DIR") // tests can't click a native dialog
        ? { canceled: false, filePaths: [devEnv("FPTCHAT_PICK_DIR")] }
        : await dialog.showOpenDialog(owner, { title: "Chọn thư mục làm workspace", properties: ["openDirectory", "createDirectory"] });
      if (canceled || !filePaths[0]) return null;
      const dir = path.resolve(filePaths[0]);
      const roots = new Set(store.getConfig().workspaces || []);
      roots.add(dir);
      store.setConfig({ workspaces: [...roots] });
      return { ref: dir, name: path.basename(dir) || dir, path: dir };
    }
    case "fsForget":
      store.setConfig({ workspaces: (store.getConfig().workspaces || []).filter((r) => r !== msg.ref) });
      return true;
    case "fs":
      // Only folders the user picked in this app can be reached.
      if (!(store.getConfig().workspaces || []).includes(msg.ref)) throw new Error("Workspace chưa được cấp quyền trên máy này");
      return fsops.run(msg.ref, msg.op, msg);
    case "mcpStdio":
      if (!msg.server || !msg.server.command) throw new Error("Thiếu lệnh chạy máy chủ MCP");
      if (!(await approveMcp(msg.server))) throw new Error("Bạn chưa cho phép chạy máy chủ MCP này trên máy tính");
      return mcp.send(msg.server, msg.message);
    case "mcpStop":
      mcp.stop(msg.id);
      return true;
    case "remoteStatus":
      return { ...remote.status({ fresh: !!msg.fresh }), savedPort: (store.getConfig().remote || {}).port };
    case "remoteEnable": {
      const { token, ...cfg } = { ...(store.getConfig().remote || {}), enabled: !!msg.on }; // (old shared token: dropped)
      if (msg.port) {
        const port = Number(msg.port);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Cổng phải từ 1024 đến 65535");
        cfg.port = port;
      }
      store.setConfig({ remote: cfg });
      if (msg.on) await startRemote(cfg); else remote.stop();
      return remote.status();
    }
    case "remoteRevoke":
      remote.revoke(msg.id ? String(msg.id) : null);
      return remote.status();
    case "remoteSnapshot":
      remote.setSnapshot(msg.data || {});
      return true;
    case "remoteChange":
      remote.localChange(msg.change);
      return true;
    case "toggleLoginItem": {
      const on = !app.getLoginItemSettings().openAtLogin;
      app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"] });
      return on;
    }
    default:
      throw new Error("unknown action");
  }
}

function startRemote(cfg) {
  const remoteCfg = () => store.getConfig().remote || {};
  return remote.start({
    webRoot: WEB_ROOT,
    port: cfg.port || 8765,
    getKey: () => store.getSecret("apiKey"),
    getBaseUrl: () => store.getConfig().baseUrl,
    sourceForUrl: (href) => sources.forUrl(href, store.getConfig(), store.getSecret),
    allowedModels: () => store.getConfig().allowedModels || [],
    providers: () => (store.getConfig().providers || []).filter((p) => p.enabled !== false).map(({ id, name, baseUrl, kind }) => ({ id, name, baseUrl, kind })),
    allowedRoots: () => store.getConfig().workspaces || [],
    fsRun: (ref, op, args) => fsops.run(ref, op, args),
    mcpSend: (server, message) => mcp.send(server, message),
    mcpAllowed: (server) => !!server.command && mcpApproved(server),
    onChange: (c) => emit("remoteDb", c), // the page applies it to its database
    devices: () => remoteCfg().devices || [],
    saveDevices: (devices) => { store.setConfig({ remote: { ...remoteCfg(), devices } }); emit("remoteDevices"); },
    approveDevice: ({ name, ip }) => ask(`Cho phép “${name}” (${ip}) dùng Luna của máy này?`,
      "Thiết bị đó sẽ xem và sửa được lịch sử trò chuyện, dự án, tác vụ, đọc/ghi file trong các workspace và dùng API key của máy này (key không bị gửi sang thiết bị).\n\nChỉ cho phép nếu đó là thiết bị của bạn và bạn vừa quét mã QR. Có thể thu hồi bất cứ lúc nào trong Cài đặt → Truy cập từ xa."),
  });
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body: body.slice(0, 240), icon: ICON });
  n.on("click", showWindow);
  n.show();
}

// ---------- window, tray, menus, hotkey ----------

function createWindow({ hidden = false } = {}) {
  const bounds = store.getConfig().bounds || { width: 1200, height: 820 };
  win = new BrowserWindow({
    ...bounds,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "Luna",
    icon: ICON,
    backgroundColor: "#262624",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
  });
  if (!hidden && !devEnv("FPTCHAT_HIDDEN")) win.once("ready-to-show", () => win.show());

  // Keep the app inside fptchat://; open everything else in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(SCHEME + "://")) { e.preventDefault(); openExternal(url); }
  });
  // Frames (artifact previews, the code runner) may not send themselves to a web address: that is a
  // way to leak data in the URL.
  win.webContents.on("will-frame-navigate", (e) => {
    if (e.isMainFrame || /^(fptchat|about|data|blob):/i.test(e.url)) return;
    e.preventDefault();
  });
  // A new document (reload, crash recovery) must announce itself again; hash changes do not count.
  win.webContents.on("did-navigate", () => { pageReady = false; });
  win.webContents.on("render-process-gone", () => { pageReady = false; win.loadURL(START_URL); });

  // Closing hides to the tray so scheduled tasks keep running.
  win.on("close", (e) => {
    store.setConfig({ bounds: win.getNormalBounds() });
    if (!quitting && tray) { e.preventDefault(); win.hide(); }
  });
  win.on("closed", () => { win = null; pageReady = false; });

  win.loadURL(START_URL);
}

function openExternal(url) {
  if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function quickAsk() {
  showWindow();
  emit("newChat");
}

function createTray() {
  const img = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip("Luna");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Mở Luna", click: showWindow },
    { label: "Hỏi nhanh (Alt+Space)", click: quickAsk },
    { label: "Cài đặt…", click: () => { showWindow(); emit("openSettings"); } },
    { type: "separator" },
    { label: "Thoát", click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on("click", showWindow);
}

function createMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "&Tệp", submenu: [
      { label: "Cuộc trò chuyện mới", accelerator: "CmdOrCtrl+N", click: () => { showWindow(); emit("newChat"); } },
      { label: "Cài đặt…", accelerator: "CmdOrCtrl+,", click: () => { showWindow(); emit("openSettings"); } },
      { type: "separator" },
      { label: "Đóng cửa sổ", accelerator: "CmdOrCtrl+W", click: () => win && win.close() },
      { label: "Thoát", accelerator: "CmdOrCtrl+Q", click: () => { quitting = true; app.quit(); } },
    ] },
    { label: "&Sửa", submenu: [
      { role: "undo", label: "Hoàn tác" }, { role: "redo", label: "Làm lại" }, { type: "separator" },
      { role: "cut", label: "Cắt" }, { role: "copy", label: "Sao chép" }, { role: "paste", label: "Dán" },
      { role: "selectAll", label: "Chọn tất cả" },
    ] },
    { label: "&Xem", submenu: [
      { role: "reload", label: "Tải lại" }, { role: "toggleDevTools", label: "Công cụ nhà phát triển" }, { type: "separator" },
      { role: "resetZoom", label: "Cỡ chữ mặc định" }, { role: "zoomIn", label: "Phóng to" }, { role: "zoomOut", label: "Thu nhỏ" },
      { type: "separator" }, { role: "togglefullscreen", label: "Toàn màn hình" },
    ] },
  ]));
}

// Right-click menu with copy/paste and spelling suggestions (Electron shows none by default).
function attachContextMenu(contents) {
  contents.on("context-menu", (_e, p) => {
    const items = [];
    for (const s of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ label: s, click: () => contents.replaceMisspelling(s) });
    if (items.length) items.push({ type: "separator" });
    if (p.isEditable) items.push({ role: "cut", label: "Cắt" }, { role: "copy", label: "Sao chép" }, { role: "paste", label: "Dán" }, { role: "selectAll", label: "Chọn tất cả" });
    else if (p.selectionText) items.push({ role: "copy", label: "Sao chép" });
    if (p.linkURL && /^https?:/.test(p.linkURL)) items.push({ label: "Sao chép liên kết", click: () => clipboard.writeText(p.linkURL) });
    if (items.length) Menu.buildFromTemplate(items).popup();
  });
}

// ---------- permissions ----------

/** The page may use the microphone (dictation) and notifications; nothing else (camera, location,
 *  USB, HID, serial, screen capture…), and nothing at all for frames from anywhere else. */
function hardenSession() {
  const ses = session.defaultSession;
  const ALLOWED = new Set(["media", "notifications", "clipboard-sanitized-write", "fullscreen"]);
  const fromApp = (u) => String(u || "").startsWith(SCHEME + "://app/");
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const ok = ALLOWED.has(permission) && fromApp(details.requestingUrl) && details.isMainFrame !== false
      && (permission !== "media" || (details.mediaTypes || []).every((t) => t === "audio"));
    callback(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) => ALLOWED.has(permission) && fromApp(origin + "/")
    && (permission !== "media" || details?.mediaType === "audio"));
  ses.setDevicePermissionHandler(() => false);
  if (ses.setDisplayMediaRequestHandler) ses.setDisplayMediaRequestHandler((_req, cb) => cb({}));
  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-attach-webview", (e) => e.preventDefault());
  });
}

// ---------- app lifecycle ----------

app.whenReady().then(() => {
  app.setAppUserModelId("com.local.fptchat"); // needed for Windows notifications
  if (!devEnv("FPTCHAT_TEST")) app.setAsDefaultProtocolClient(DEEP_LINK);
  registerProtocol();
  hardenSession();
  ipcMain.handle("native", (e, msg) => {
    if (!trustedSender(e)) throw new Error("not allowed");
    return handle(msg, e.sender);
  });
  app.on("web-contents-created", (_e, contents) => attachContextMenu(contents));
  createMenu();
  if (!devEnv("FPTCHAT_TEST")) createTray();
  createWindow({ hidden: process.argv.includes("--hidden") });
  if (!devEnv("FPTCHAT_TEST")) globalShortcut.register("Alt+Space", quickAsk);

  const rcfg = store.getConfig().remote;
  if (rcfg && rcfg.enabled) startRemote(rcfg).catch((e) => notify("Truy cập từ xa chưa bật được", e.message));

  tasks.start({ notify, onResults: () => emit("taskResults"), resolve: (model) => sources.resolve(model, store.getConfig(), store.getSecret), allowedModels: () => store.getConfig().allowedModels || [] });

  const link = process.argv.find((a) => a.startsWith(DEEP_LINK + "://"));
  if (link) handleDeepLink(link);
});

app.on("before-quit", () => { quitting = true; });
app.on("will-quit", () => { globalShortcut.unregisterAll(); mcp.stopAll(); remote.stop(); });
app.on("window-all-closed", () => { if (!tray) app.quit(); });
app.on("activate", showWindow);

module.exports = { allowedTarget };
