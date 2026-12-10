// Tools the model can call (OpenAI function calling). Each tool: schema + run(args, ctx).
import { settings } from "./state.js";
import { proxyFetch, generateImage } from "./api.js";
import { NATIVE } from "./native.js";
import { REMOTE } from "./remote-env.js";
import { addMemory } from "./features/memory.js";
import { WORKSPACE_TOOLS } from "./features/workspace.js";
import { SKILL_TOOLS, skillToolEnabled } from "./features/skills.js";
import { mcpTools } from "./features/mcp.js";
import { approveTool } from "./features/guard.js";
import { SUBAGENT_TOOL } from "./features/subagents.js";

const MATH = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  log: Math.log10, ln: Math.log, log2: Math.log2, exp: Math.exp, pow: Math.pow, min: Math.min, max: Math.max,
  pi: Math.PI, e: Math.E,
};

/** Arithmetic with the MATH functions, parsed here (no eval, so the app's CSP can forbid it). */
export function calculate(expression) {
  const expr = String(expression).replace(/\^/g, "**").replace(/×/g, "*").replace(/÷/g, "/").replace(/,(?=\d{3}\b)/g, "").toLowerCase();
  if (!/^[\d\s+\-*/%().,a-z_]*$/i.test(expr)) throw new Error("Biểu thức chứa ký tự không hợp lệ");
  const toks = expr.match(/\d*\.?\d+(?:e[+-]?\d+)?|\*\*|[a-z_]+|[-+*/%(),]/g) || [];
  let i = 0;
  const peek = () => toks[i];
  const eat = (t) => { if (toks[i] !== t) throw new Error("Không tính được"); i++; };
  const primary = () => {
    const t = toks[i++];
    if (t === undefined) throw new Error("Không tính được");
    if (/^[\d.]/.test(t)) return Number(t);
    if (t === "(") { const v = sum(); eat(")"); return v; }
    if (/^[a-z_]+$/.test(t)) {
      if (!Object.hasOwn(MATH, t)) throw new Error("Hàm không hỗ trợ: " + t);
      const f = MATH[t];
      if (typeof f !== "function") return f;
      eat("(");
      const args = [];
      if (peek() !== ")") { args.push(sum()); while (peek() === ",") { i++; args.push(sum()); } }
      eat(")");
      return f(...args);
    }
    throw new Error("Không tính được");
  };
  const unary = () => (peek() === "-" ? (i++, -unary()) : peek() === "+" ? (i++, unary()) : power());
  const power = () => { const b = primary(); return peek() === "**" ? (i++, b ** unary()) : b; };
  const product = () => {
    let v = unary();
    while (["*", "/", "%"].includes(peek())) { const op = toks[i++]; const r = unary(); v = op === "*" ? v * r : op === "/" ? v / r : v % r; }
    return v;
  };
  const sum = () => {
    let v = product();
    while (peek() === "+" || peek() === "-") { const op = toks[i++]; const r = product(); v = op === "+" ? v + r : v - r; }
    return v;
  };
  const v = sum();
  if (i !== toks.length || typeof v !== "number" || Number.isNaN(v)) throw new Error("Không tính được");
  return v;
}

function htmlToText(html, baseUrl) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,noscript,svg,nav,footer,header,aside,form,iframe").forEach((n) => n.remove());
  const title = doc.title || "";
  const links = [...doc.querySelectorAll("a[href]")].slice(0, 20).map((a) => {
    try { return `${a.textContent.trim().slice(0, 60)} → ${new URL(a.getAttribute("href"), baseUrl).href}`; } catch { return null; }
  }).filter(Boolean);
  const text = (doc.body?.innerText || doc.body?.textContent || "").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+/g, " ").trim();
  return { title, text, links };
}

async function fetchUrl(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error("URL phải bắt đầu bằng http(s)://");
  let res;
  if (NATIVE || REMOTE) res = await proxyFetch(url.replace(/^http:/i, "https:"));
  else if (settings.fetchProxy) res = await fetch(settings.fetchProxy.replace(/\/+$/, "") + "/fetch?url=" + encodeURIComponent(url));
  else res = await fetch(url); // works only for CORS-enabled sites
  if (!res.ok) {
    // The native proxy explains connection failures (blocked by the network, bad certificate…) in the body.
    const body = (await res.text().catch(() => "")).trim();
    let why = "";
    try { why = JSON.parse(body)?.error?.message || ""; } catch {}
    if (!why && res.status === 502 && body && body.length < 600 && !/^</.test(body)) why = body;
    throw new Error(why || `HTTP ${res.status}` + (body && !/^</.test(body) ? `: ${body.slice(0, 200)}` : ""));
  }
  const ct = res.headers.get("content-type") || "";
  const body = await res.text();
  if (!ct.includes("html")) return { url, text: body.slice(0, 15000) };
  const { title, text, links } = htmlToText(body, url);
  return { url, title, text: text.slice(0, 15000), links };
}

async function webSearch(query, ctx) {
  const res = await proxyFetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.tavilyKey}` },
    body: JSON.stringify({ query, max_results: 6, search_depth: "basic", include_answer: false }),
  });
  if (!res.ok) throw new Error(`Tìm kiếm lỗi HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  const start = ctx.sources.length;
  const results = (j.results || []).map((r, i) => {
    ctx.sources.push({ n: start + i + 1, title: r.title, url: r.url });
    return { n: start + i + 1, title: r.title, url: r.url, content: (r.content || "").slice(0, 1200) };
  });
  return { results, note: "Trích dẫn nguồn trong câu trả lời bằng số trong ngoặc vuông, ví dụ [1], [2]." };
}

/** Registry. `enabled()` decides whether the tool is offered to the model. */
export const TOOLS = {
  calculator: {
    label: "Máy tính",
    schema: {
      description: "Tính toán biểu thức số học chính xác. Hỗ trợ + - * / % ^, ngoặc và các hàm sqrt, sin, cos, tan, log, ln, exp, abs, round, min, max, pi, e.",
      parameters: { type: "object", properties: { expression: { type: "string", description: "Ví dụ: (1250000 * 1.08^3) / 12" } }, required: ["expression"] },
    },
    run: ({ expression }) => ({ expression, result: calculate(expression) }),
  },
  get_current_datetime: {
    label: "Ngày giờ",
    schema: { description: "Lấy ngày giờ hiện tại và múi giờ của người dùng.", parameters: { type: "object", properties: {} } },
    run: () => {
      const d = new Date();
      return { iso: d.toISOString(), local: d.toLocaleString("vi-VN", { dateStyle: "full", timeStyle: "short" }), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    },
  },
  web_search: {
    label: "Tìm kiếm web",
    enabled: () => !!settings.tavilyKey,
    schema: {
      description: "Tìm kiếm trên Internet để lấy thông tin mới hoặc kiểm chứng sự thật. Dùng khi câu hỏi cần dữ liệu thời sự, giá cả, sự kiện gần đây.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
    run: ({ query }, ctx) => webSearch(query, ctx),
  },
  fetch_url: {
    label: "Đọc trang web",
    enabled: () => NATIVE || REMOTE || !!settings.fetchProxy,
    schema: {
      description: "Tải và đọc nội dung văn bản của một trang web từ URL.",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
    run: ({ url }) => fetchUrl(url),
  },
  save_memory: {
    label: "Ghi nhớ",
    enabled: () => settings.memoryOn,
    schema: {
      description: "Lưu một thông tin lâu dài, hữu ích về người dùng (sở thích, nghề nghiệp, mục tiêu…) để dùng trong các cuộc trò chuyện sau. Chỉ dùng khi người dùng chia sẻ điều đáng nhớ hoặc yêu cầu ghi nhớ.",
      parameters: { type: "object", properties: { fact: { type: "string", description: "Một câu ngắn ở ngôi thứ ba, ví dụ: Người dùng thích trả lời ngắn gọn." } }, required: ["fact"] },
    },
    run: async ({ fact }) => {
      if (!confirm(`AI muốn ghi nhớ:\n“${fact}”\n\nĐồng ý?`)) return { saved: false, reason: "Người dùng từ chối" };
      return { saved: await addMemory(fact) };
    },
  },
  schedule_task: {
    label: "Lên lịch",
    schema: {
      description: "Tạo một tác vụ tự động chạy theo lịch (ví dụ: mỗi sáng 8h tóm tắt tin tức). Kết quả được gửi vào một cuộc trò chuyện riêng và thông báo cho người dùng.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Tên ngắn của tác vụ" },
          prompt: { type: "string", description: "Yêu cầu sẽ được gửi cho AI mỗi lần chạy" },
          type: { type: "string", enum: ["once", "daily", "weekly", "interval"] },
          time: { type: "string", description: "Giờ chạy HH:MM (24h), cho once/daily/weekly" },
          date: { type: "string", description: "Ngày YYYY-MM-DD, cho once" },
          days: { type: "array", items: { type: "integer" }, description: "Các thứ trong tuần cho weekly: 0=CN, 1=T2 … 6=T7" },
          hours: { type: "number", description: "Chu kỳ (giờ) cho interval" },
        },
        required: ["name", "prompt", "type"],
      },
    },
    run: async (args) => {
      const { createTaskFromTool } = await import("./features/scheduler.js");
      return createTaskFromTool(args);
    },
  },
  generate_image: {
    label: "Tạo ảnh",
    enabled: () => !!settings.imageModel,
    schema: {
      description: "Tạo một hình ảnh từ mô tả. Ảnh sẽ hiển thị cho người dùng.",
      parameters: { type: "object", properties: { prompt: { type: "string", description: "Mô tả chi tiết (nên bằng tiếng Anh)" } }, required: ["prompt"] },
    },
    run: async ({ prompt }, ctx) => {
      const url = await generateImage(prompt, ctx.signal);
      ctx.images.push(url);
      return { ok: true, note: "Ảnh đã được tạo và hiển thị cho người dùng. Đừng chèn link ảnh vào câu trả lời." };
    },
  },
};

for (const [name, t] of Object.entries(WORKSPACE_TOOLS)) TOOLS[name] = { ...t, enabled: (o) => !!o?.workspace };
// Skill tools are offered when a skill that lists them is on (run_javascript/create_file also with a workspace).
for (const [name, t] of Object.entries(SKILL_TOOLS)) {
  TOOLS[name] = { ...t, enabled: (o) => skillToolEnabled(name, o?.conv) || (!!o?.workspace && (name === "run_javascript" || name === "create_file")) };
}

TOOLS.run_subagents = { ...SUBAGENT_TOOL, enabled: (o) => settings.subagentsOn !== false && !o?.depth };
/** Tools a subagent never gets: no nesting, nothing that outlives the conversation. */
const MAIN_ONLY = new Set(["run_subagents", "schedule_task", "save_memory"]);

/** Built-in, skill, workspace and MCP tools. */
export const getTool = (name) => TOOLS[name] || mcpTools()[name];

/** Tools offered for this turn. `opts` = { workspace, conv } of the conversation. */
export function toolSchemas(opts = {}) {
  return Object.entries({ ...TOOLS, ...mcpTools() })
    .filter(([name, t]) => (!t.enabled || t.enabled(opts)) && !(opts.depth && MAIN_ONLY.has(name)))
    .map(([name, t]) => ({ type: "function", function: { name, ...t.schema } }));
}

export async function runTool(name, argsJson, ctx) {
  const tool = getTool(name);
  if (!tool) return { error: "Không có công cụ " + name };
  let args = {};
  try {
    args = argsJson ? JSON.parse(argsJson) : {};
  } catch {
    return { error: "Tham số không phải JSON hợp lệ" };
  }
  if (ctx?.depth && MAIN_ONLY.has(name)) return { error: "Subagent không được dùng công cụ " + name };
  if (!(await approveTool(name, tool, args, ctx?.conv, ctx?.agentTitle))) return { error: "Người dùng không cho phép dùng công cụ này. Đừng thử lại cách khác để gửi dữ liệu ra ngoài." };
  try {
    return await tool.run(args, ctx);
  } catch (e) {
    return { error: e.message || String(e) };
  }
}
