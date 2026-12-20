// Mindmap parser + serializer: indentation tree with shape wrappers and
// ::icon() lines. Renaming keeps the wrappers; adding a child inserts one
// level deeper; deleting removes the subtree. Mindmaps always parse.

import { indentOf } from "./text";
import { unquote } from "./text";
import type { BodyLine } from "./text";
import type { MmNode, MindmapModel, ParseError } from "./types";

interface WrapPair {
  open: string;
  close: string;
}

const WRAPS: WrapPair[] = [
  { open: "(((", close: ")))" },
  { open: "((", close: "))" },
  { open: "([", close: "])" },
  { open: "[(", close: ")]" },
  { open: "{{", close: "}}" },
  { open: "[[", close: "]]" },
  // mermaid v13 mindmap shapes: `))bang((` must match before the cloud `)cloud(`.
  { open: "))", close: "((" },
  { open: ")", close: "(" },
  { open: "[", close: "]" },
  { open: "(", close: ")" },
  { open: "{", close: "}" },
  { open: ">", close: "]" },
];

function splitWrappers(text: string): {
  inner: string;
  wrapOpen: string;
  wrapClose: string;
  id: string | null;
} {
  const t = text.trim();
  const tryWrap = (s: string): { inner: string; wrapOpen: string; wrapClose: string } | null => {
    for (const w of WRAPS) {
      if (
        s.startsWith(w.open) &&
        s.endsWith(w.close) &&
        s.length >= w.open.length + w.close.length
      ) {
        return {
          inner: unquote(s.slice(w.open.length, s.length - w.close.length).trim()),
          wrapOpen: w.open,
          wrapClose: w.close,
        };
      }
    }
    return null;
  };
  const direct = tryWrap(t);
  if (direct) return { ...direct, id: null };
  // `root((mind))` form: a leading identifier before the wrapper.
  const idMatch = /^([\p{L}\p{N}_-]+)\s*/u.exec(t);
  if (idMatch && idMatch[0].length < t.length) {
    const wrapped = tryWrap(t.slice(idMatch[0].length));
    if (wrapped) return { ...wrapped, id: idMatch[1] ?? null };
  }
  return { inner: unquote(t), wrapOpen: "", wrapClose: "", id: null };
}

export interface MindmapParse {
  model: MindmapModel;
}

export function parseMindmap(
  lines: BodyLine[],
): MindmapParse | { error: ParseError } {
  const stack: { node: MmNode; depth: number }[] = [];
  let root: MmNode | null = null;
  let rootDepth = -1;
  let sibCounters = new Map<string, number>();

  const makeKey = (parentKey: string | null): string => {
    const base = parentKey ?? "m";
    const count = (sibCounters.get(base) ?? -1) + 1;
    sibCounters.set(base, count);
    return parentKey ? `${parentKey}.${count}` : `m${count}`;
  };

  for (const line of lines) {
    if (line.text === null) continue;
    const raw = line.text;
    const t = raw.trim();
    if (t.length === 0) continue;
    const n = line.n;

    if (t === "mindmap") continue;

    // ::icon(...) attaches to the previous node.
    const iconMatch = /^::icon\((.*)\)\s*$/.exec(t);
    if (iconMatch && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top) top.node.icon = iconMatch[1] ?? null;
      continue;
    }

    const depth = indentOf(raw);
    const { inner, wrapOpen, wrapClose, id } = splitWrappers(t);

    while (stack.length > 0 && (stack[stack.length - 1]?.depth ?? -1) >= depth) {
      stack.pop();
    }
    const parentEntry = stack.length > 0 ? stack[stack.length - 1] : null;
    if (!parentEntry) {
      // The first (shallowest) node is the root.
      root = {
        key: "m0",
        id,
        text: inner,
        wrapOpen,
        wrapClose,
        icon: null,
        children: [],
        srcLine: n,
      };
      rootDepth = depth;
      sibCounters = new Map([["m0", -1]]);
      stack.push({ node: root, depth });
      continue;
    }
    const node: MmNode = {
      key: makeKey(parentEntry.node.key),
      id,
      text: inner,
      wrapOpen,
      wrapClose,
      icon: null,
      children: [],
      srcLine: n,
    };
    parentEntry.node.children.push(node);
    stack.push({ node, depth });
    void rootDepth;
  }

  if (!root) {
    root = {
      key: "m0",
      id: null,
      text: "Root",
      wrapOpen: "",
      wrapClose: "",
      icon: null,
      children: [],
      srcLine: 1,
    };
  }

  return { model: { kind: "mindmap", root } };
}

function serializeNode(node: MmNode, depth: number, out: string[]): void {
  const indent = "  ".repeat(depth);
  const body = node.wrapOpen
    ? `${node.wrapOpen}${node.text}${node.wrapClose}`
    : node.text;
  // An explicit id is kept whenever it differs from the text.
  const text = node.id && node.id !== node.text ? `${node.id}${body}` : body;
  out.push(`${indent}${text}`);
  // Icons are written on their own line after the node they decorate.
  if (node.icon) out.push(`${indent}::icon(${node.icon})`);
  for (const child of node.children) serializeNode(child, depth + 1, out);
}

export function serializeMindmap(m: MindmapModel): string[] {
  const out: string[] = ["mindmap"];
  const body: string[] = [];
  serializeNode(m.root, 1, body);
  out.push(...body);
  return out;
}
