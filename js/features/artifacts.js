// Artifacts / Canvas: preview HTML, SVG and Mermaid code blocks in a sandboxed panel.
import { state } from "../state.js";
import { pathOf } from "../tree.js";
import { extractCodeBlocks, escapeHtml, PREVIEWABLE } from "../markdown.js";
import { $, el, copyText, download } from "../ui.js";

let items = []; // [{lang, code, label}]
let index = 0;
let mode = "preview";

const isPreviewable = (b) => PREVIEWABLE.has(b.lang) || (b.lang === "xml" && /^\s*<svg/i.test(b.code));
const kind = (b) => (b.lang === "xml" ? "svg" : b.lang);

function collect() {
  const out = [];
  for (const n of pathOf(state.current)) {
    if (n.role !== "assistant") continue;
    for (const b of extractCodeBlocks(n.content)) if (isPreviewable(b)) out.push(b);
  }
  const count = {};
  return out.map((b) => ({ ...b, label: `${kind(b).toUpperCase()} v${(count[kind(b)] = (count[kind(b)] || 0) + 1)}` }));
}

async function srcdoc(b) {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const k = kind(b);
  if (k === "html") return /<html[\s>]/i.test(b.code) ? b.code : `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${b.code}`;
  if (k === "svg") return `<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%;display:grid;place-items:center;background:${dark ? "#1e1e1e" : "#fff"}}svg{max-width:100%;max-height:100vh}</style>${b.code}`;
  // The preview frame has no access to the app's origin, so Mermaid goes in inline.
  return `<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:16px;font-family:sans-serif;background:${dark ? "#1e1e1e" : "#fff"}}</style>
<pre class="mermaid">${escapeHtml(b.code)}</pre><script>${(await mermaidJs()).replace(/<\/script/gi, "<\\/script")}</script>
<script>mermaid.initialize({startOnLoad:true,theme:${JSON.stringify(dark ? "dark" : "default")},securityLevel:"strict"})</script>`;
}

let mermaidText;
const mermaidJs = async () => (mermaidText ??= await (await fetch(new URL("../../vendor/mermaid/mermaid.min.js", import.meta.url))).text());

function paint() {
  const panel = $("#artifactPanel");
  const b = items[index];
  if (!b) return close();
  const sel = $("#artSelect");
  sel.innerHTML = "";
  items.forEach((it, i) => sel.append(el("option", { value: i, text: it.label, selected: i === index })));
  $("#artTabPreview").classList.toggle("on", mode === "preview");
  $("#artTabCode").classList.toggle("on", mode === "code");
  const body = $("#artBody");
  body.innerHTML = "";
  if (mode === "preview") {
    // artifact.html carries its own CSP (no network, no remote images); the sandbox gives it an
    // opaque origin and no popups, forms or top-level navigation. See artifact.html.
    const f = el("iframe", { sandbox: "allow-scripts allow-modals", title: "Xem trước", src: new URL("../../artifact.html", import.meta.url).href });
    const html = srcdoc(b);
    const onMsg = async (e) => {
      if (e.source !== f.contentWindow || !e.data?.artifactReady) return;
      removeEventListener("message", onMsg);
      f.contentWindow.postMessage({ html: await html }, "*");
    };
    addEventListener("message", onMsg);
    body.append(f);
  } else {
    body.append(el("pre", { class: "art-code" }, el("code", { text: b.code })));
  }
  panel.hidden = false;
  document.getElementById("app").classList.add("art-open");
}

export function openArtifact(code) {
  items = collect();
  index = Math.max(0, items.findIndex((b) => b.code === code));
  if (index === 0 && code && !items.length) items = [{ lang: "html", code, label: "HTML" }];
  mode = "preview";
  paint();
}

export function close() {
  $("#artifactPanel").hidden = true;
  document.getElementById("app").classList.remove("art-open");
  $("#artBody").innerHTML = "";
}

export function initArtifacts() {
  $("#artClose").onclick = close;
  $("#artTabPreview").onclick = () => { mode = "preview"; paint(); };
  $("#artTabCode").onclick = () => { mode = "code"; paint(); };
  $("#artSelect").onchange = (e) => { index = +e.target.value; paint(); };
  $("#artCopy").onclick = (e) => copyText(items[index].code, e.currentTarget);
  $("#artDownload").onclick = () => {
    const b = items[index];
    const ext = { html: "html", svg: "svg", xml: "svg", mermaid: "mmd" }[b.lang] || "txt";
    download(`artifact-${index + 1}.${ext}`, b.code);
  };
}
