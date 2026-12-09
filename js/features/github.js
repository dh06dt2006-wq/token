// GitHub workspaces: a repository on GitHub used like a local folder, through the REST API only
// (api.github.com allows CORS, so this works in the browser and in the app shells alike; no git).
//
// Each conversation works on its own branch "luna/…", cut from the workspace's base branch the first
// time something is committed. Writes go to an overlay on the conversation (conv.ghPending) and are
// committed together after the turn (chat.js → afterTurn), one commit per turn with changes.
import { settings } from "../state.js";
import { proxyFetch } from "../api.js";
import { put } from "../store.js";
import { REMOTE } from "../remote-env.js";

const API = "https://api.github.com";
const MAX_FILE = 5 * 1024 * 1024;
const IGNORE = /(^|\/)(\.git|node_modules|\.venv|venv|__pycache__|dist|build|\.next|\.idea|\.vscode|DerivedData|Pods|target)(\/|$)|(^|\/)\.DS_Store$/;

export class GitHubError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function explain(status, body, path) {
  const msg = body?.message || "";
  if (status === 401) return "GitHub từ chối token (sai hoặc đã hết hạn). Kiểm tra GitHub token trong Cài đặt → Công cụ.";
  if (status === 403 && /rate limit/i.test(msg)) return "Đã chạm giới hạn số lần gọi GitHub API, thử lại sau ít phút.";
  if (status === 403) return `Token không có quyền cho thao tác này (${msg || path}). Với token fine-grained, cấp quyền Contents: Read and write cho repo${/pulls/.test(path) ? " và Pull requests: Read and write" : ""}.`;
  if (status === 404) return "Không tìm thấy trên GitHub (repo/nhánh/file không tồn tại, hoặc token không được cấp quyền vào repo này).";
  if (status === 409) return "Repo trống (chưa có commit nào). Hãy tạo ít nhất một commit trên GitHub trước.";
  return `GitHub lỗi ${status}: ${msg || "không rõ"}`;
}

/** One GitHub REST call. */
export async function gh(path, { method = "GET", body, token = settings.githubToken } = {}) {
  // On a phone connected by Remote access the computer adds its own token to the request.
  if (!token && !REMOTE) throw new GitHubError(0, "Chưa có GitHub token. Thêm ở Cài đặt → Công cụ → GitHub token.");
  const res = await proxyFetch(API + path, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch {}
  if (!res.ok) throw new GitHubError(res.status, explain(res.status, j, path));
  return j;
}

const enc = encodeURIComponent;
const repoPath = (ws) => `/repos/${enc(ws.owner)}/${enc(ws.repo)}`;
const refPath = (branch) => branch.split("/").map(enc).join("/");

/** "owner/repo", "https://github.com/owner/repo(.git)(/tree/branch)" → {owner, repo, branch?} */
export function parseRepo(input) {
  const s = String(input || "").trim().replace(/\.git$/, "");
  const m = /^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/)?([\w.-]+)\/([\w.-]+)(?:\/tree\/(.+))?\/?$/.exec(s);
  return m ? { owner: m[1], repo: m[2], branch: m[3] } : null;
}

export async function whoAmI(token) {
  return (await gh("/user", { token })).login;
}

export async function repoInfo(owner, repo) {
  const r = await gh(`/repos/${enc(owner)}/${enc(repo)}`);
  const branches = await gh(`/repos/${enc(owner)}/${enc(repo)}/branches?per_page=100`).catch(() => []);
  return { defaultBranch: r.default_branch, canPush: !!r.permissions?.push, private: !!r.private, branches: branches.map((b) => b.name), url: r.html_url };
}

// ---------------- reading ----------------

async function headOf(ws, branch) {
  return (await gh(`${repoPath(ws)}/git/ref/heads/${refPath(branch)}`)).object.sha;
}

/** The commit this conversation reads from: its own branch, or the base branch until then. */
async function readCommit(ws, conv) {
  if (conv?.gh?.head) return conv.gh.head;
  return headOf(ws, ws.base);
}

const treeCache = new Map(); // commit sha → {tree sha, entries: Map(path → {sha, size})}
async function treeOf(ws, commitSha) {
  const key = ws.owner + "/" + ws.repo + "@" + commitSha;
  if (treeCache.has(key)) return treeCache.get(key);
  const commit = await gh(`${repoPath(ws)}/git/commits/${commitSha}`);
  const t = await gh(`${repoPath(ws)}/git/trees/${commit.tree.sha}?recursive=1`);
  const entries = new Map();
  for (const e of t.tree || []) if (e.type === "blob") entries.set(e.path, { sha: e.sha, size: e.size || 0 });
  const out = { sha: commit.tree.sha, entries, truncated: !!t.truncated };
  treeCache.set(key, out);
  if (treeCache.size > 30) treeCache.delete(treeCache.keys().next().value);
  return out;
}

const pending = (conv) => (conv.ghPending ||= {});
const norm = (p) => String(p || "").replace(/\\/g, "/").split("/").filter((s) => s && s !== ".").join("/");
const b64ToBlob = (b64) => new Blob([Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0))]);
const textToB64 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};

/** All files the conversation sees: the branch's tree with its uncommitted changes on top. */
async function fileMap(ws, conv) {
  const tree = await treeOf(ws, await readCommit(ws, conv));
  const files = new Map([...tree.entries].map(([p, e]) => [p, e.size]));
  for (const [p, v] of Object.entries(conv?.ghPending || {})) files.set(p, v.content != null ? new TextEncoder().encode(v.content).length : Math.floor((v.base64?.length || 0) * 0.75));
  return { tree, files };
}

async function readFile(ws, conv, path) {
  const p = norm(path);
  const over = conv?.ghPending?.[p];
  if (over) return over.content != null ? new Blob([over.content]) : b64ToBlob(over.base64);
  const tree = await treeOf(ws, await readCommit(ws, conv));
  const e = tree.entries.get(p);
  if (!e) throw new Error(`Không có file ${p} trong repo`);
  if (e.size > MAX_FILE) throw new Error(`File quá lớn (${Math.round(e.size / 1024)} KB, tối đa 5 MB)`);
  const b = await gh(`${repoPath(ws)}/git/blobs/${e.sha}`);
  return b64ToBlob(b.content || "");
}

export const githubOps = {
  async list(ws, { path, recursive }, conv) {
    const base = norm(path);
    const { files } = await fileMap(ws, conv);
    const entries = [];
    const seen = new Set();
    const add = (e) => { if (!seen.has(e.path)) { seen.add(e.path); entries.push(e); } };
    for (const [p, size] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
      if (entries.length >= 500) break;
      if (IGNORE.test(p) || (base && !p.startsWith(base + "/"))) continue;
      const parts = (base ? p.slice(base.length + 1) : p).split("/");
      const depth = recursive ? 5 : 1; // folders deeper than this are shown, not opened
      for (let i = 1; i < Math.min(parts.length, depth + 1); i++) add({ path: parts.slice(0, i).join("/"), type: "dir" });
      if (parts.length <= depth) add({ path: parts.join("/"), type: "file", size });
    }
    return { entries: entries.slice(0, 500), truncated: entries.length >= 500 };
  },
  async readBytes(ws, { path }, conv) {
    return readFile(ws, conv, path);
  },
  async write(ws, { path, content, base64 }, conv) {
    if (!conv) throw new Error("Thiếu cuộc trò chuyện để ghi vào repo");
    if (ws.readOnly) throw new Error("Token GitHub chỉ có quyền đọc repo này, không ghi được. Cấp quyền Contents: Read and write rồi kết nối lại repo.");
    const p = norm(path);
    if (!p) throw new Error("Thiếu tên file");
    pending(conv)[p] = content != null ? { content: String(content) } : { base64 };
    await put("convs", conv);
    return { ok: true, staged: true, note: "Đã lưu; sẽ được commit lên GitHub sau lượt trả lời này." };
  },
  async search(ws, { query, path }, conv) {
    const q = String(query).toLowerCase();
    const base = norm(path);
    const { tree, files } = await fileMap(ws, conv);
    const matches = [];
    const inScope = (p) => !IGNORE.test(p) && (!base || p.startsWith(base + "/"));
    const scan = (p, text) => text.split("\n").forEach((line, i) => {
      if (matches.length < 100 && line.toLowerCase().includes(q)) matches.push({ path: p, line: i + 1, text: line.trim().slice(0, 200) });
    });
    for (const p of files.keys()) if (inScope(p) && p.toLowerCase().includes(q)) matches.push({ path: p, line: 0, text: "(tên file khớp)" });
    for (const [p, v] of Object.entries(conv?.ghPending || {})) if (inScope(p) && v.content != null) scan(p, v.content);
    // Contents: read the small text files of the tree (GitHub's code search only covers the default branch).
    let scanned = 0;
    for (const [p, e] of tree.entries) {
      if (matches.length >= 100 || scanned >= 150) break;
      if (!inScope(p) || conv?.ghPending?.[p] || e.size > 100_000 || /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|jar|woff2?|ttf|mp[34]|mov|xlsx?|docx?)$/i.test(p)) continue;
      scanned++;
      try {
        const text = await (await readFile(ws, conv, p)).text();
        if (!text.slice(0, 1000).includes("\u0000")) scan(p, text);
      } catch {}
    }
    return { matches, truncated: matches.length >= 100 || scanned >= 150, note: scanned >= 150 ? "Chỉ quét 150 file đầu; thu hẹp bằng path nếu chưa thấy." : undefined };
  },
};

// ---------------- committing ----------------

export const pendingCount = (conv) => Object.keys(conv?.ghPending || {}).length;

const slug = (s) => String(s || "thay-doi").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d")
  .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "thay-doi";

export const branchUrl = (ws, conv) => `https://github.com/${ws.owner}/${ws.repo}/tree/${conv?.gh?.branch || ws.base}`;

async function ensureBranch(ws, conv) {
  if (conv.gh?.branch) return;
  const head = await headOf(ws, ws.base);
  let name = `luna/${slug(conv.title)}-${(conv.id || "").replace(/[^a-z0-9]/gi, "").slice(-4).toLowerCase() || Math.random().toString(36).slice(2, 6)}`;
  try {
    await gh(`${repoPath(ws)}/git/refs`, { method: "POST", body: { ref: "refs/heads/" + name, sha: head } });
  } catch (e) {
    if (e.status !== 422) throw e; // name taken: add a suffix once
    name += "-" + Math.random().toString(36).slice(2, 5);
    await gh(`${repoPath(ws)}/git/refs`, { method: "POST", body: { ref: "refs/heads/" + name, sha: head } });
  }
  conv.gh = { branch: name, head, base: ws.base, repo: ws.owner + "/" + ws.repo };
}

async function commitOn(ws, conv, parent, message, changes) {
  const tree = await treeOf(ws, parent);
  const items = [];
  for (const [path, v] of changes) {
    const blob = await gh(`${repoPath(ws)}/git/blobs`, { method: "POST", body: v.content != null ? { content: v.content, encoding: "utf-8" } : { content: v.base64, encoding: "base64" } });
    items.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = await gh(`${repoPath(ws)}/git/trees`, { method: "POST", body: { base_tree: tree.sha, tree: items } });
  return gh(`${repoPath(ws)}/git/commits`, { method: "POST", body: { message, tree: newTree.sha, parents: [parent] } });
}

/** Commits the conversation's pending changes to its branch. Returns {sha, url, branch, files} or null. */
export async function commitPending(ws, conv, message) {
  const changes = Object.entries(conv.ghPending || {});
  if (!changes.length) return null;
  await ensureBranch(ws, conv);
  const ref = `${repoPath(ws)}/git/refs/heads/${refPath(conv.gh.branch)}`;
  let parent = conv.gh.head;
  let commit = await commitOn(ws, conv, parent, message, changes);
  try {
    await gh(ref, { method: "PATCH", body: { sha: commit.sha, force: false } });
  } catch (e) {
    if (e.status !== 422) throw e;
    // Someone pushed to the branch meanwhile. Fine if they did not touch our files: commit on top.
    const remote = await headOf(ws, conv.gh.branch);
    const [mine, theirs] = await Promise.all([treeOf(ws, parent), treeOf(ws, remote)]);
    const clash = changes.map(([p]) => p).filter((p) => mine.entries.get(p)?.sha !== theirs.entries.get(p)?.sha);
    if (clash.length) throw new GitHubError(409, `Nhánh ${conv.gh.branch} vừa có thay đổi khác ở cùng file (${clash.join(", ")}). Thay đổi của bạn vẫn được giữ; hãy xem nhánh trên GitHub rồi thử lại.`);
    parent = remote;
    commit = await commitOn(ws, conv, parent, message, changes);
    await gh(ref, { method: "PATCH", body: { sha: commit.sha, force: false } });
  }
  conv.gh.head = commit.sha;
  conv.ghPending = {};
  await put("convs", conv);
  return { sha: commit.sha, url: `https://github.com/${ws.owner}/${ws.repo}/commit/${commit.sha}`, branch: conv.gh.branch, files: changes.map(([p]) => p) };
}

export async function discardPending(conv) {
  conv.ghPending = {};
  await put("convs", conv);
}

export async function createPullRequest(ws, conv) {
  if (!conv.gh?.branch) throw new Error("Cuộc trò chuyện này chưa có commit nào.");
  try {
    const pr = await gh(`${repoPath(ws)}/pulls`, { method: "POST", body: {
      title: conv.title || "Thay đổi từ Luna",
      head: conv.gh.branch,
      base: ws.base,
      body: "Tạo từ cuộc trò chuyện trong Luna.\n\nCác thay đổi được AI thực hiện và commit tự động sau mỗi lượt; hãy xem kỹ trước khi merge.",
    } });
    conv.gh.pr = pr.html_url;
    await put("convs", conv);
    return pr.html_url;
  } catch (e) {
    if (e.status === 422) {
      const open = await gh(`${repoPath(ws)}/pulls?head=${enc(ws.owner + ":" + conv.gh.branch)}&state=open`).catch(() => []);
      if (open[0]) return open[0].html_url;
      throw new Error("Chưa tạo được Pull Request: nhánh chưa có thay đổi so với " + ws.base + ", hoặc PR đã tồn tại.");
    }
    throw e;
  }
}

/** Commit message for a turn: the user's request, then the files. */
export function commitMessage(conv, userText, files, model) {
  const first = String(userText || "Thay đổi").replace(/\s+/g, " ").trim();
  return [`Luna: ${first.length > 60 ? first.slice(0, 59) + "…" : first}`, "", ...files.map((f) => "- " + f), "", `Cuộc trò chuyện: ${conv.title || ""}`, model ? `Model: ${model}` : ""].filter((l, i, a) => l || a[i - 1]).join("\n").trim();
}
