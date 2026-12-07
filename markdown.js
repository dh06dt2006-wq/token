// Minimal, dependency-free Markdown renderer (safe: escapes all HTML first).
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function safeUrl(u) {
  const url = u.replace(/&amp;/g, "&").trim();
  return /^(https?:|mailto:)/i.test(url) ? escapeHtml(url) : "#";
}

function inline(text) {
  // text is already HTML-escaped
  const codes = [];
  text = text.replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = text
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, u) => `<img alt="${alt}" src="${safeUrl(u)}" style="max-width:100%">`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => `<a href="${safeUrl(u)}" target="_blank" rel="noopener">${t}</a>`)
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, p, u) => `${p}<a href="${safeUrl(u)}" target="_blank" rel="noopener">${u}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

function codeBlock(lang, code) {
  return `<div class="codeblock"><div class="cb-head"><span>${escapeHtml(lang || "code")}</span><button class="cb-copy" type="button">Sao chép</button></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
}

function splitRow(line) {
  return line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
}

function blocks(src) {
  const lines = escapeHtml(src).split("\n");
  let html = "";
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    let m;
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      const n = Math.min(m[1].length + 1, 4);
      html += `<h${n}>${inline(m[2])}</h${n}>`;
      i++; continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { html += "<hr>"; i++; continue; }

    // Table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = splitRow(line);
      i += 2;
      let t = "<table><thead><tr>" + head.map((h) => `<th>${inline(h)}</th>`).join("") + "</tr></thead><tbody>";
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        t += "<tr>" + splitRow(lines[i]).map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>";
        i++;
      }
      html += t + "</tbody></table>";
      continue;
    }

    // Blockquote
    if (/^&gt;\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) buf.push(lines[i++].replace(/^&gt;\s?/, ""));
      html += `<blockquote>${blocks(unescape(buf.join("\n")))}</blockquote>`;
      continue;
    }

    // Lists (with simple nesting by indentation)
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      html += list(lines, i, (next) => (i = next));
      continue;
    }

    // Paragraph
    const buf = [];
    while (
      i < lines.length && lines[i].trim() &&
      !/^(#{1,6})\s/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) && !/^&gt;/.test(lines[i])
    ) buf.push(lines[i++]);
    html += `<p>${buf.map(inline).join("<br>")}</p>`;
  }
  return html;
}

function unescape(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

function list(lines, start, setI) {
  const indentOf = (l) => l.match(/^\s*/)[0].length;
  const baseIndent = indentOf(lines[start]);
  const ordered = /^\s*\d+[.)]/.test(lines[start]);
  const startNum = ordered ? parseInt(lines[start].trim(), 10) : 1;
  let html = ordered ? `<ol${startNum !== 1 ? ` start="${startNum}"` : ""}>` : "<ul>";
  let i = start;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) {
      // blank line: continue list only if next line is an item at same/greater indent
      if (i + 1 < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i + 1]) && indentOf(lines[i + 1]) >= baseIndent) { i++; continue; }
      break;
    }
    const ind = indentOf(l);
    const item = l.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
    if (item && ind === baseIndent) {
      let body = inline(item[2]);
      i++;
      // continuation lines & nested lists
      while (i < lines.length && lines[i].trim() && indentOf(lines[i]) > baseIndent) {
        if (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) body += list(lines, i, (n) => (i = n));
        else body += "<br>" + inline(lines[i++].trim());
      }
      html += `<li>${body}</li>`;
    } else if (ind < baseIndent || !item) break;
    else break;
  }
  setI(i);
  return html + (ordered ? "</ol>" : "</ul>");
}

export function renderMarkdown(src) {
  if (!src) return "";
  // Split out fenced code blocks first (an unclosed fence while streaming is treated as code).
  const parts = src.split(/^```/m);
  let html = "";
  for (let k = 0; k < parts.length; k++) {
    if (k % 2 === 0) html += blocks(parts[k]);
    else {
      const nl = parts[k].indexOf("\n");
      const lang = nl === -1 ? parts[k].trim() : parts[k].slice(0, nl).trim();
      const code = nl === -1 ? "" : parts[k].slice(nl + 1).replace(/\n$/, "");
      html += codeBlock(lang, code);
    }
  }
  return html;
}
