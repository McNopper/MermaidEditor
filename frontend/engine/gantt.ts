// Gantt chart parser + serializer.
//
// mermaid 13's grammar (its own gantt parser is the reference):
//   gantt
//   title <text>          dateFormat <fmt>        axisFormat <fmt>
//   excludes <days>       includes <days>         todayMarker <off|...>
//   tickInterval <...>    (statements kept as written)
//   section <name>
//   <label> : <tags>
// `:` splits the label from the tags (a label can never hold a colon), and
// `;` ends a statement. The tags are mermaid's own task data - an optional
// id, a start (`2026-01-01`, `after <id>`, ...) and a length (`10d`,
// `until 2026-02-01`), with `milestone` and the `done`/`crit`/`active`
// statuses among them - kept as written.
//
// The order is the drawing: mermaid numbers the tasks (`task0`, `task1`
// on the bars), numbers the id-less ones' ids by it (`task1`, `task2` in
// the AST), and sorts the bars by date in the DOM. The model keeps the
// statements in document order (see GanttModel) and a line the engine
// does not structure stays verbatim, in place.

import type { BodyLine } from "./text";
import type {
  GanttModel,
  GanttStatement,
  GanttTask,
  ParseError,
} from "./types";

export interface GanttParse {
  model: GanttModel;
}

const RE_HEADER = /^gantt(?![\p{L}\p{N}])/iu;
const RE_TITLE = /^title\s+(.+)$/i;
const RE_SETTING = /^(dateFormat|axisFormat|excludes|includes|todayMarker|tickInterval)\b(.*)$/i;
const RE_SECTION = /^section\s+(.+)$/i;

export function parseGantt(lines: BodyLine[]): GanttParse | { error: ParseError } {
  const statements: GanttStatement[] = [];
  let taskCount = 0;
  let sectionCount = 0;

  for (const line of lines) {
    if (!line || line.text === null) continue;
    const n = line.n;

    const t = line.text.trim();
    if (t.length === 0) continue;

    // the header is not a statement (`gantt` alone on the first line)
    if (statements.length === 0 && RE_HEADER.test(t)) continue;

    // `title` and the settings take the rest of the line as written
    const title = RE_TITLE.exec(t);
    if (title) {
      statements.push({ kind: "title", text: (title[1] ?? "").trim(), srcLine: n });
      continue;
    }
    if (RE_SETTING.test(t)) {
      statements.push({ kind: "setting", text: t, srcLine: n });
      continue;
    }

    const section = RE_SECTION.exec(t);
    if (section) {
      // a section name is the rest of the line (colons included)
      sectionCount += 1;
      statements.push({ kind: "section", key: `s${sectionCount}`, name: (section[1] ?? "").trim(), srcLine: n });
      continue;
    }

    // `;` ends a statement to mermaid - but its label keeps the separator
    // (`A :1d; B :1d` draws the labels "A" and "; B"), a split this engine
    // cannot reproduce: the line stays as written
    if (t.includes(";")) {
      statements.push({ kind: "raw", text: line.text.trimEnd(), srcLine: n });
      continue;
    }

    // The task: `<label> : <tags>` - the FIRST colon splits them, and
    // neither side may be empty (`A :` is not a task mermaid accepts).
    const colon = t.indexOf(":");
    const label = colon < 0 ? "" : t.slice(0, colon).trim();
    const tags = colon < 0 ? "" : t.slice(colon + 1).trim();
    if (colon < 0 || label.length === 0 || tags.length === 0 || t.includes("%%")) {
      // a line with an inline comment reads it into the task data (a bad
      // duration in mermaid): kept as written
      statements.push({ kind: "raw", text: line.text.trimEnd(), srcLine: n });
      continue;
    }
    taskCount += 1;
    statements.push({ kind: "task", key: `t${taskCount}`, label, tags, srcLine: n });
  }

  return { model: { kind: "gantt", statements } };
}

export function serializeGantt(m: GanttModel): string[] {
  const out: string[] = ["gantt"];
  for (const s of m.statements) {
    switch (s.kind) {
      case "title":
        out.push(`    title ${s.text}`.trimEnd());
        break;
      case "setting":
        out.push(`    ${s.text}`);
        break;
      case "section":
        out.push(`    section ${s.name}`);
        break;
      case "task":
        out.push(`    ${s.label} : ${s.tags}`);
        break;
      case "raw":
        out.push(s.text);
        break;
    }
  }
  return out;
}

// ------------------------------------------------------------- readers

export function gTasks(m: GanttModel): GanttTask[] {
  return m.statements.filter((s): s is GanttTask => s.kind === "task");
}

export function gTaskByKey(m: GanttModel, key: string): GanttTask | null {
  return gTasks(m).find((t) => t.key === key) ?? null;
}

/** The title that draws (the last `title` statement). */
export function gTitle(m: GanttModel): Extract<GanttStatement, { kind: "title" }> | null {
  for (let i = m.statements.length - 1; i >= 0; i -= 1) {
    const s = m.statements[i];
    if (s && s.kind === "title") return s;
  }
  return null;
}

/** The section a statement stands under: the nearest `section` before it. */
export function gSectionOf(m: GanttModel, key: string): string | null {
  let section: string | null = null;
  for (const s of m.statements) {
    if (s.kind === "section") section = s.key;
    if ("key" in s && s.key === key) return section;
  }
  return null;
}

/** The task id its tags give it (null: they carry none - mermaid numbers
 *  those `task1`, `task2`, ... by their document order). The id is the
 *  first tag when the tags have one (`a1, 2026-01-01, 10d`), or the tag
 *  after `milestone` (`milestone, m1, ...`). */
export function gTaskTagId(task: GanttTask): string | null {
  const pieces = task.tags.split(",").map((s) => s.trim());
  const milestone = pieces[0]?.toLowerCase() === "milestone";
  const first = milestone ? pieces[1] : pieces[0];
  const id = milestone || pieces.length >= 3 ? first : undefined;
  return id !== undefined && id.length > 0 ? id : null;
}

/** The id the renderer tags the task's bar with (`t:<id>`). A repeated id
 *  gets mermaid's counter: `x`, `x@2`, `x@3` in statement order. */
export function gTaskAstId(m: GanttModel, task: GanttTask): string {
  const explicit = gTaskTagId(task);
  if (explicit !== null) {
    let repeats = 0;
    for (const t of gTasks(m)) {
      if (gTaskTagId(t) !== explicit) continue;
      repeats += 1;
      if (t === task) return repeats === 1 ? explicit : `${explicit}@${repeats}`;
    }
    return explicit;
  }
  let n = 0;
  for (const t of gTasks(m)) {
    if (gTaskTagId(t) === null) n += 1;
    if (t === task) break;
  }
  return `task${n}`;
}
