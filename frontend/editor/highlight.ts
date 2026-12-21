// Mermaid syntax highlighting for the text pane underlay. A pragmatic,
// stateful line tokenizer: keywords, arrows/operators, strings, numbers,
// comments, frontmatter and @{ } metadata blocks. No dependencies.

const KEYWORDS = new Set([
  // headers
  "flowchart", "graph", "sequenceDiagram", "classDiagram", "stateDiagram",
  "stateDiagram-v2", "erDiagram", "mindmap", "pie", "gantt", "timeline",
  "gitGraph", "quadrantChart", "journey", "kanban", "block-beta", "block",
  "architecture-beta", "sankey-beta", "xychart-beta", "radar-beta",
  "treemap-beta", "requirementDiagram", "packet-beta", "zenuml", "usecase",
  "agentflow", "cynefin", "eventmodeling", "ishikawa", "railroad",
  "treeview", "venn", "wardley", "C4Context", "C4Container", "C4Component",
  "C4Dynamic", "C4Deployment",
  // flowchart statements
  "subgraph", "end", "direction", "classDef", "class", "style", "click",
  "linkStyle",
  // sequence statements
  "autonumber", "participant", "actor", "activate", "deactivate", "Note",
  "over", "left", "right", "loop", "alt", "else", "opt", "par", "and",
  "critical", "option", "break", "box",
  // state / er / class
  "state", "note",
  // pie / gantt / timeline / block / others
  "showData", "title", "dateFormat", "axisFormat", "section", "task",
  "columns", "space",
  "commit", "branch", "merge", "checkout", "cherry-pick", "accTitle",
  "accDescr", "Person", "System", "SystemDb", "SystemQueue", "Boundary",
  "Rel", "Relationship",
  // systemBoundary / global / flow (agentflow, usecase)
  "systemBoundary", "global", "flow", "connector",
]);

interface ArrowSpec {
  re: RegExp;
}

// Operators, longest-first. ER cardinalities included.
const ARROWS: ArrowSpec[] = [
  { re: /<<->>/ },
  { re: /~~~/ },
  { re: /-->>|--\)|--x|--o|-->/ },
  { re: /<<--/ },
  { re: /-\.\.->|-\.\.-|-.->|-.x-|-.o-|-\.->/ },
  { re: /-\.-|-\.-/ },
  { re: /====>|====|==o|==x|==>/ },
  { re: /<\|--|\.\.\|>|<--/ },
  { re: /---->|---|----/ },
  { re: /--o|--x|o--o|x--x|o--|x--/ },
  { re: /->>|->/ },
  { re: /-x|-o|-\)/ },
  { re: /-->|-->|<-->|<-->/ },
  { re: /[|}][o|](?:--|\.\.)[o{][|{]?/ }, // ER: ||--o{  }o..o{
  { re: /--|\.\./ },
  { re: /:::/ },
];

const WORD_RE = /[A-Za-z_][A-Za-z0-9_-]*/y;
const NUMBER_RE = /-?\d+(?:\.\d+)?/y;
const SPACE_RE = /\s+/y;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function span(cls: string, text: string): string {
  return `<span class="${cls}">${escapeHtml(text)}</span>`;
}

export interface HighlightLine {
  html: string;
}

export interface HighlightState {
  frontmatterDepth: number;
  inBlockString: boolean;
}

export function initialHighlightState(): HighlightState {
  return { frontmatterDepth: 0, inBlockString: false };
}

/** Tokenize one line; carries the frontmatter / block-string state forward. */
export function highlightLine(
  line: string,
  state: HighlightState,
): HighlightLine {
  const trimmed = line.trim();

  if (trimmed === "---") {
    return { html: span("tok-front", line) };
  }

  if (state.frontmatterDepth > 0) {
    const key = /^(\s*)([\w-]+)(:)(.*)$/.exec(line);
    if (key) {
      return {
        html:
          (key[1] ?? "") +
          span("tok-kw", key[2] ?? "") +
          span("tok-br", key[3] ?? "") +
          escapeHtml(key[4] ?? ""),
      };
    }
    return { html: escapeHtml(line) };
  }

  if (trimmed.startsWith("%%{")) {
    return { html: span("tok-meta", line) };
  }

  if (trimmed.startsWith("%%")) {
    return { html: span("tok-com", line) };
  }

  // Mermaid markdown strings: "` ... `" possibly spanning lines.
  if (state.inBlockString) {
    const ticks = (line.match(/`/g) ?? []).length;
    const done = ticks % 2 === 1;
    if (done) state.inBlockString = false;
    return { html: span("tok-str", line) };
  }

  let out = "";
  let i = 0;
  const n = line.length;
  while (i < n) {
    const rest = line.slice(i);

    // Whitespace
    SPACE_RE.lastIndex = 0;
    const sp = SPACE_RE.exec(rest);
    if (sp && sp.index === 0) {
      out += sp[0] ?? "";
      i += sp[0]?.length ?? 0;
      continue;
    }

    // Strings
    if (rest[0] === '"') {
      const close = rest.indexOf('"', 1);
      if (close > 0) {
        out += span("tok-str", rest.slice(0, close + 1));
        i += close + 1;
        continue;
      }
      // Unclosed string: till end of line.
      out += span("tok-str", rest);
      break;
    }
    if (rest[0] === "`") {
      const close = rest.indexOf("`", 1);
      if (close > 0) {
        out += span("tok-str", rest.slice(0, close + 1));
        i += close + 1;
        continue;
      }
      state.inBlockString = true;
      out += span("tok-str", rest);
      break;
    }

    // @{ ... } metadata blocks
    if (rest.startsWith("@{")) {
      const close = rest.indexOf("}");
      if (close > 0) {
        out += span("tok-meta", rest.slice(0, close + 1));
        i += close + 1;
        continue;
      }
      out += span("tok-meta", rest);
      break;
    }

    // Arrows / operators
    let matched = false;
    for (const spec of ARROWS) {
      const m = spec.re.exec(rest);
      if (m && m.index === 0 && (m[0]?.length ?? 0) > 0) {
        const token = m[0] ?? "";
        // Avoid eating identifier characters after a bare `--` or `..`.
        if (token === "--" || token === "..") {
          const next = rest.slice(token.length)[0];
          if (next && /[A-Za-z0-9_]/.test(next)) {
            continue;
          }
        }
        out += span("tok-arr", token);
        i += token.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // Numbers
    NUMBER_RE.lastIndex = 0;
    const num = NUMBER_RE.exec(rest);
    if (num && num.index === 0) {
      out += span("tok-num", num[0]);
      i += num[0].length;
      continue;
    }

    // Words
    WORD_RE.lastIndex = 0;
    const word = WORD_RE.exec(rest);
    if (word && word.index === 0) {
      const w = word[0];
      if (KEYWORDS.has(w)) {
        out += span("tok-kw", w);
      } else {
        out += escapeHtml(w);
      }
      i += w.length;
      continue;
    }

    // Brackets / pipes
    const ch = rest[0] ?? "";
    if (ch.length === 0) break;
    if ("[](){}|".includes(ch)) {
      out += span("tok-br", ch);
    } else if (ch === "#" && rest.startsWith("#quot;")) {
      out += span("tok-str", "#quot;");
      i += 5;
      continue;
    } else {
      out += escapeHtml(ch);
    }
    i += 1;
  }

  return { html: out };
}

/** Tokenize a whole document into per-line HTML fragments. */
export function highlightDocument(text: string): HighlightLine[] {
  const state = initialHighlightState();
  const lines = text.split("\n");
  const result: HighlightLine[] = [];
  let fences = 0;
  for (const line of lines) {
    if (line.trim() === "---") {
      fences += 1;
      if (fences % 2 === 1) state.frontmatterDepth = 1;
      else state.frontmatterDepth = 0;
      result.push({ html: span("tok-front", line) });
      continue;
    }
    result.push(highlightLine(line, state));
  }
  return result;
}
