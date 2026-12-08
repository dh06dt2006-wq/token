// MCP (Model Context Protocol) client: connect tool servers and offer their tools to the model.
//  • HTTP ("Streamable HTTP"): any app; in the native apps requests go through the native proxy
//    (no CORS), in a browser the server must allow CORS.
//  • stdio (local command, e.g. `npx -y @modelcontextprotocol/server-filesystem C:\\work`):
//    Windows app only — the shell starts the process (desktop/mcp.js).
import { getKV, setKV } from "../store.js";
import { NATIVE, PLATFORM, native } from "../native.js";
import { proxyFetch } from "../api.js";
import { REMOTE, rjson } from "../remote-env.js";
import { el, uid, toast, openSheet } from "../ui.js";

const PROTOCOL = "2025-06-18";
const CLIENT = { name: "fpt-chat", version: "2.1" };

export const PRESETS = [
  { name: "Context7", transport: "http", url: "https://mcp.context7.com/mcp", note: "Tài liệu mới nhất của thư viện/framework lập trình" },
  { name: "DeepWiki", transport: "http", url: "https://mcp.deepwiki.com/mcp", note: "Hỏi đáp về mã nguồn các repo GitHub công khai" },
  { name: "GitHub", transport: "http", url: "https://api.githubcopilot.com/mcp/", token: true, note: "Issue, PR, code trên GitHub (cần Personal Access Token)" },
  { name: "Filesystem", transport: "stdio", command: "npx", args: "-y @modelcontextprotocol/server-filesystem C:\\Users\\Public\\Documents", note: "Đọc/ghi thư mục trên máy (cần Node.js)" },
  { name: "Git", transport: "stdio", command: "uvx", args: "mcp-server-git", note: "Lịch sử, diff, commit của repo git (cần uv)" },
  { name: "SQLite", transport: "stdio", command: "uvx", args: "mcp-server-sqlite --db-path C:\\data\\ketoan.db", note: "Truy vấn cơ sở dữ liệu SQLite (cần uv)" },
];

export const allServers = () => getKV("mcpServers", []);
const saveServers = (list) => setKV("mcpServers", list);
export const stdioSupported = () => (NATIVE && PLATFORM === "windows") || REMOTE; // remote: runs on the computer

// ---------------- transport ----------------

const sessions = new Map(); // server id → { sessionId, tools: [...], ready: Promise }
let seq = 0;

function parseSse(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
    if (data) try { out.push(JSON.parse(data)); } catch {}
  }
  return out;
}

async function httpRpc(server, method, params, notify = false) {
  const s = sessions.get(server.id) || {};
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": PROTOCOL };
  if (s.sessionId) headers["Mcp-Session-Id"] = s.sessionId;
  if (server.token) headers.Authorization = /^(bearer|basic|token) /i.test(server.token) ? server.token : "Bearer " + server.token;
  const id = ++seq;
  const body = JSON.stringify(notify ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params });
  const res = await proxyFetch(server.url, { method: "POST", headers, body });
  const sid = res.headers.get("mcp-session-id");
  if (sid) sessions.set(server.id, { ...sessions.get(server.id), sessionId: sid });
  if (notify) return null;
  if (!res.ok) throw new Error(`MCP ${server.name}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const ct = res.headers.get("content-type") || "";
  const msgs = ct.includes("event-stream") ? parseSse(await res.text()) : [await res.json()];
  const msg = msgs.find((m) => m.id === id) || msgs.at(-1);
  if (!msg) throw new Error(`MCP ${server.name}: không có phản hồi`);
  if (msg.error) throw new Error(`MCP ${server.name}: ${msg.error.message || JSON.stringify(msg.error)}`);
  return msg.result;
}

async function stdioRpc(server, method, params, notify = false) {
  const payload = {
    server: { id: server.id, command: server.command, args: server.args || "", env: server.env || "" },
    message: notify ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: ++seq, method, params },
  };
  const msg = REMOTE ? await rjson("/__remote__/mcp", payload) : await native("mcpStdio", payload);
  if (notify) return null;
  if (msg?.error) throw new Error(`MCP ${server.name}: ${msg.error.message || JSON.stringify(msg.error)}`);
  return msg?.result;
}

const rpc = (server, ...a) => (server.transport === "stdio" ? stdioRpc(server, ...a) : httpRpc(server, ...a));

async function connect(server) {
  await rpc(server, "initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT });
  await rpc(server, "notifications/initialized", {}, true);
  const tools = [];
  let cursor;
  do {
    const r = await rpc(server, "tools/list", cursor ? { cursor } : {});
    tools.push(...(r?.tools || []));
    cursor = r?.nextCursor;
  } while (cursor && tools.length < 500);
  return tools;
}

/** Tools of one server, connecting on first use (cached for the session). */
export function serverTools(server) {
  let s = sessions.get(server.id);
  if (!s?.ready) {
    s = { ...s };
    s.ready = connect(server).catch((e) => { sessions.delete(server.id); throw e; });
    sessions.set(server.id, s);
  }
  return s.ready;
}

export function disconnect(server) {
  sessions.delete(server.id);
  if (server.transport === "stdio") native("mcpStop", { id: server.id }).catch(() => {});
}

// ---------------- tools for the model ----------------

const slug = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
let current = {}; // tool name → tool, rebuilt by loadMcpTools()
const warned = new Set();

/** Connects enabled servers (if needed) and returns their tools in the app's tool format. */
export async function loadMcpTools() {
  const out = {};
  const servers = allServers().filter((s) => s.enabled && (s.transport !== "stdio" || stdioSupported()));
  await Promise.all(servers.map(async (server) => {
    try {
      for (const t of await serverTools(server)) {
        const name = ("mcp_" + slug(server.name) + "_" + slug(t.name)).slice(0, 64);
        out[name] = {
          label: `${server.name}: ${t.title || t.name}`,
          schema: { description: (t.description || t.name).slice(0, 1000), parameters: t.inputSchema?.type ? t.inputSchema : { type: "object", properties: {} } },
          external: true, // MCP servers are third parties: see features/guard.js
          run: (args) => callTool(server, t.name, args),
        };
      }
    } catch (e) {
      if (!warned.has(server.id)) { warned.add(server.id); toast(`Không kết nối được MCP “${server.name}”: ${e.message}`, 5000); }
    }
  }));
  current = out;
  return out;
}

export const mcpTools = () => current;

async function callTool(server, name, args) {
  const r = await rpc(server, "tools/call", { name, arguments: args || {} });
  const parts = (r?.content || []).map((c) => {
    if (c.type === "text") return c.text;
    if (c.type === "resource") return c.resource?.text || `[resource ${c.resource?.uri}]`;
    if (c.type === "resource_link") return `[${c.name || c.uri}](${c.uri})`;
    return `[${c.type}]`;
  });
  const text = parts.join("\n").slice(0, 30000);
  if (r?.isError) return { error: text || "Công cụ báo lỗi" };
  return r?.structuredContent ? { result: r.structuredContent, text } : { text };
}

// ---------------- settings UI ----------------

export function manageMcp() {
  const box = el("div", { class: "stack" });
  const render = () => {
    box.innerHTML = "";
    box.append(el("p", { class: "muted small", text:
      "Máy chủ MCP cung cấp thêm công cụ cho AI (tài liệu lập trình, GitHub, cơ sở dữ liệu, file…). Công cụ của các máy chủ đang bật được dùng trong mọi cuộc trò chuyện khi “Cho phép AI dùng công cụ” đang bật."
      + (NATIVE ? "" : " Trên trình duyệt, máy chủ HTTP phải cho phép CORS; app iOS/macOS/Windows thì không cần.") }));
    const list = allServers();
    if (!list.length) box.append(el("p", { class: "muted", text: "Chưa có máy chủ MCP nào." }));
    for (const s of list) {
      const status = el("small", { class: "muted" });
      const unsupported = s.transport === "stdio" && !stdioSupported();
      box.append(el("div", { class: "card stack" },
        el("div", { class: "row" },
          el("label", { class: "check grow" },
            el("input", { type: "checkbox", checked: !!s.enabled, disabled: unsupported, onchange: (e) => { saveServers(allServers().map((x) => (x.id === s.id ? { ...x, enabled: e.target.checked } : x))); disconnect(s); } }),
            el("b", { text: " " + s.name })),
          el("button", { class: "btn ghost", type: "button", text: "Kiểm tra", onclick: async () => {
            status.textContent = "Đang kết nối…";
            disconnect(s);
            try {
              const tools = await serverTools(s);
              status.textContent = `✅ ${tools.length} công cụ: ` + tools.map((t) => t.name).slice(0, 12).join(", ") + (tools.length > 12 ? "…" : "");
            } catch (e) { status.textContent = "❌ " + e.message; }
          } }),
          el("button", { class: "btn danger", type: "button", text: "Xoá", onclick: async () => {
            if (!confirm(`Xoá máy chủ MCP “${s.name}”?`)) return;
            disconnect(s);
            await saveServers(allServers().filter((x) => x.id !== s.id));
            render();
          } })),
        el("small", { class: "muted", text: s.transport === "stdio" ? `stdio: ${s.command} ${s.args || ""}` : `HTTP: ${s.url}${s.token ? " · có token" : ""}` }),
        unsupported && el("small", { class: "muted", text: "Máy chủ chạy lệnh cục bộ (stdio) chỉ dùng được trong app Windows." }),
        status));
    }
    box.append(el("h3", { text: "Thêm máy chủ" }), addForm(render));
  };
  render();
  openSheet("Máy chủ MCP", box, { wide: true });
}

function addForm(onAdded) {
  const name = el("input", { class: "field", placeholder: "Tên, ví dụ Context7" });
  const transport = el("select", { class: "field" },
    el("option", { value: "http", text: "HTTP (máy chủ từ xa)" }),
    el("option", { value: "stdio", text: "Lệnh cục bộ — stdio (app Windows)", disabled: !stdioSupported() }));
  const url = el("input", { class: "field", type: "url", placeholder: "https://…/mcp" });
  const token = el("input", { class: "field", type: "password", autocomplete: "off", placeholder: "Token (nếu máy chủ yêu cầu)" });
  const command = el("input", { class: "field", placeholder: "npx" });
  const args = el("input", { class: "field", placeholder: "-y @modelcontextprotocol/server-filesystem C:\\work" });
  const env = el("input", { class: "field", placeholder: "Biến môi trường: KEY=value; KEY2=value2 (tuỳ chọn)" });
  const httpRow = el("div", { class: "stack" }, url, token);
  const stdioRow = el("div", { class: "stack", hidden: true }, command, args, env);
  transport.onchange = () => { httpRow.hidden = transport.value !== "http"; stdioRow.hidden = transport.value !== "stdio"; };
  const presets = el("div", { class: "row wrap" }, ...PRESETS.filter((p) => p.transport === "http" || stdioSupported()).map((p) =>
    el("button", { class: "btn ghost small", type: "button", title: p.note, text: p.name, onclick: () => {
      name.value = p.name;
      transport.value = p.transport;
      transport.onchange();
      if (p.transport === "http") { url.value = p.url; token.placeholder = p.token ? "Token (bắt buộc)" : "Token (không cần)"; }
      else { command.value = p.command; args.value = p.args; }
      toast(p.note);
    } })));
  return el("div", { class: "stack" },
    el("small", { class: "muted", text: "Gợi ý:" }), presets,
    name, transport, httpRow, stdioRow,
    el("div", { class: "row end" }, el("button", { class: "btn primary", type: "button", text: "Thêm", onclick: async () => {
      const s = { id: uid(), name: name.value.trim() || "MCP", transport: transport.value, enabled: true };
      if (s.transport === "http") {
        if (!/^https?:\/\//.test(url.value.trim())) return toast("Nhập URL máy chủ MCP");
        s.url = url.value.trim();
        s.token = token.value.trim();
      } else {
        if (!command.value.trim()) return toast("Nhập lệnh chạy máy chủ");
        Object.assign(s, { command: command.value.trim(), args: args.value.trim(), env: env.value.trim() });
      }
      await saveServers([...allServers(), s]);
      onAdded();
    } })));
}

