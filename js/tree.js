// Conversations are trees of messages so that edits and regenerations become branches (‹ 1/2 ›)
// instead of overwriting history. Each node remembers which child is selected; the visible thread
// is found by following those selections from the root.
import { uid } from "./ui.js";

export function newConv(fields = {}) {
  const now = Date.now();
  return { id: uid(), title: "Cuộc trò chuyện mới", titleAuto: true, created: now, updated: now, nodes: {}, selRoot: null, pinned: false, ...fields };
}

/** Visible thread, root → leaf. */
export function pathOf(conv) {
  const out = [];
  let id = conv?.selRoot;
  const seen = new Set();
  while (id && conv.nodes[id] && !seen.has(id)) {
    seen.add(id);
    const n = conv.nodes[id];
    out.push(n);
    id = n.selChild;
  }
  return out;
}

export function childrenOf(conv, parentId) {
  return Object.values(conv.nodes)
    .filter((n) => (n.parentId ?? null) === (parentId ?? null))
    .sort((a, b) => a.created - b.created);
}

export const siblingsOf = (conv, node) => childrenOf(conv, node.parentId);

export function select(conv, node) {
  if (node.parentId) conv.nodes[node.parentId].selChild = node.id;
  else conv.selRoot = node.id;
}

export function addNode(conv, parentId, fields) {
  const node = { id: uid(), parentId: parentId ?? null, created: Date.now(), ...fields };
  // Guarantee strictly increasing timestamps so sibling order is stable.
  const last = Object.values(conv.nodes).reduce((m, n) => Math.max(m, n.created), 0);
  if (node.created <= last) node.created = last + 1;
  conv.nodes[node.id] = node;
  select(conv, node);
  return node;
}

/** Move to the previous/next sibling branch of `node`. */
export function switchBranch(conv, node, dir) {
  const sibs = siblingsOf(conv, node).filter((n) => !n.cmpHidden);
  const i = sibs.findIndex((n) => n.id === node.id);
  const next = sibs[i + dir];
  if (next) select(conv, next);
}

export const lastNode = (conv) => pathOf(conv).at(-1) || null;

/** Convert the v1 linear format ([{role, content, …}]) into a tree. */
export function fromLinear(messages) {
  const nodes = {};
  let prev = null;
  let selRoot = null;
  let t = Date.now() - messages.length;
  for (const m of messages) {
    const n = { ...m, id: uid() + Math.random().toString(36).slice(2, 4), parentId: prev ? prev.id : null, created: t++ };
    nodes[n.id] = n;
    if (prev) prev.selChild = n.id;
    else selRoot = n.id;
    prev = n;
  }
  return { nodes, selRoot, titleAuto: false };
}
