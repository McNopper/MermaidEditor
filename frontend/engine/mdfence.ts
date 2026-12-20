// Markdown files: the editor edits the FIRST ```mermaid fenced block of a
// .md document; everything outside the fence is preserved byte-for-byte.

export interface FenceMatch {
  /** Full source with the fence content replaced by `replacement`. */
  implant: (replacement: string) => string;
  /** Current fence content. */
  text: string;
}

const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*mermaid[^\n]*\n([\s\S]*?)\n?[ \t]*\2[ \t]*$/m;

export function findMermaidFence(md: string): FenceMatch | null {
  const m = FENCE_RE.exec(md);
  if (!m) return null;
  const full = m[0] ?? "";
  const indent = m[1] ?? "";
  const marker = m[2] ?? "```";
  const inner = m[3] ?? "";
  return {
    text: inner,
    implant: (replacement: string): string => {
      const body = replacement.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
      const rebuilt = `${indent}${marker}mermaid\n${body}\n${indent}${marker}`;
      return md.slice(0, m.index) + rebuilt + md.slice(m.index + full.length);
    },
  };
}
