// Timeline parser + serializer.
//
// mermaid 13's grammar (its own timeline parser is the reference):
//   timeline
//   title <text>              accTitle: <text>
//   accDescr: <text>          accDescr { <text> }          (multi-line)
//   section <name>
//   <period> : <event> [: <event> ...]     a period with its events
//              : <event> [...]             more events of the period above
// ` : ` (blanks around the colon) is the separator: an event, a period
// label or a section name can never contain one, and `2002:A` is not a
// statement at all. A title keeps its quotes (mermaid draws them); so does
// a section name.
//
// The order is the drawing: mermaid numbers periods, events and sections
// by their position (`per:N`, `ev:N.M`, `sec:N`), so the model keeps the
// statements in document order (see TimelineModel) and a line the engine
// does not structure stays verbatim, in place.

import type { BodyLine } from "./text";
import type {
  ParseError,
  TlPeriod,
  TlSection,
  TlRaw,
  TimelineModel,
} from "./types";

export interface TimelineParse {
  model: TimelineModel;
}

const RE_HEADER = /^timeline(?![\p{L}\p{N}])/iu;
const RE_TITLE = /^title\s+(.+)$/i;
const RE_BARE_TITLE = /^title\s*$/i;
const RE_ACC_TITLE = /^accTitle\s*:\s*(.*)$/i;
const RE_ACC_DESCR = /^accDescr\s*:\s*(.*)$/i;
const RE_ACC_DESCR_OPEN = /^accDescr\s*\{(.*)$/i;
const RE_SECTION = /^section\s+(.+?)\s*$/i;
const RE_CONTINUE = /^: (.+)$/;
const RE_EVENT_SPLIT = /:(?= |$)/;

/** Where an inline `%%` comment starts (outside quotes); -1 when none. */
function commentAt(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line.charAt(i);
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "%" && line.charAt(i + 1) === "%") return i;
  }
  return -1;
}

/**
 * The events of one statement's tail (`A : B` -> ["A", "B"]), split the way
 * mermaid's lexer splits them: at a `:` followed by a blank or the end of
 * the line (a `:` elsewhere is event text: `2002 : a:b` is one event). A
 * piece may not be empty (`A : : B` is not a statement mermaid accepts).
 */
function readEvents(tail: string): string[] | null {
  const events = tail.split(RE_EVENT_SPLIT).map((s) => s.trim());
  return events.length > 0 && events.every((e) => e.length > 0) ? events : null;
}

export function parseTimeline(
  lines: BodyLine[],
): TimelineParse | { error: ParseError } {
  const items: Array<TlSection | TlPeriod | TlRaw> = [];
  let title: string | null = null;
  let titleLine: number | null = null;
  let accTitle: string | null = null;
  let accDescr: string | null = null;
  let periodCount = 0;
  let sectionCount = 0;

  /** The period an event line continues: the last one written, wherever
   *  in the document it stands (inside a section or not). */
  const lastPeriod = (): TlPeriod | null => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (!item || item.kind === "raw") continue;
      return item.kind === "section"
        ? item.periods[item.periods.length - 1] ?? null
        : item;
    }
    return null;
  };
  const addPeriod = (period: TlPeriod, n: number): void => {
    periodCount += 1;
    period.key = `p${periodCount}`;
    void n;
    const tail = items[items.length - 1];
    if (tail && tail.kind === "section") tail.periods.push(period);
    else items.push(period);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.text === null) continue;
    const n = line.n;
    const raw = (text: string): void => {
      items.push({ kind: "raw", text: text.trimEnd(), srcLine: n });
    };

    // `accDescr {` opens a multi-line description (see the quadrant
    // parser: what follows its `}` on that line is more statements).
    const open = RE_ACC_DESCR_OPEN.exec(line.text.trim());
    if (open) {
      const firstRest = open[1] ?? "";
      const block: string[] = [firstRest];
      let closed = firstRest.includes("}");
      while (!closed && i + 1 < lines.length) {
        i += 1;
        block.push(lines[i]?.raw ?? "");
        closed = block[block.length - 1]?.includes("}") ?? true;
      }
      const joined = block.join("\n");
      const end = joined.indexOf("}");
      if (end < 0) {
        for (const l of block) if (l.trim().length > 0) items.push({ kind: "raw", text: l.trimEnd(), srcLine: n });
        continue;
      }
      accDescr = joined.slice(0, end).replace(/\n\s+/g, "\n").trim();
      const remainder = joined.slice(end + 1);
      if (remainder.trim().length > 0) items.push({ kind: "raw", text: remainder.trim(), srcLine: n });
      continue;
    }

    const t = line.text.trim();
    if (t.length === 0) continue;

    // the header is not a statement (`timeline` alone on the first line)
    if (items.length === 0 && title === null && accTitle === null && accDescr === null && RE_HEADER.test(t)) {
      continue;
    }
    // a comment line (mermaid reads `#` and `%%` at a statement start as
    // trivia) and a bare `title` (mermaid reads it as a title continuing on
    // the next line) are kept as written
    if (t.startsWith("#") || t.startsWith("%%") || RE_BARE_TITLE.test(t)) {
      raw(line.text);
      continue;
    }

    // `title`, `accTitle:` and `accDescr:` take the rest of the LINE
    // (an inline `%%` comment included, as mermaid reads it).
    const titleMatch = RE_TITLE.exec(t);
    if (titleMatch) {
      title = (titleMatch[1] ?? "").trim();
      titleLine = n;
      continue;
    }
    const accTitleMatch = RE_ACC_TITLE.exec(t);
    if (accTitleMatch) {
      accTitle = (accTitleMatch[1] ?? "").trim();
      continue;
    }
    const accDescrMatch = RE_ACC_DESCR.exec(t);
    if (accDescrMatch) {
      accDescr = (accDescrMatch[1] ?? "").trim();
      continue;
    }

    const at = commentAt(t);
    if (at >= 0 && t.indexOf("#") === at) {
      // a `#` in a label starts a comment (the label run ends there) - the
      // line is kept as written. `%%` and `#` after the separator are text
      // (mermaid reads `2002 : A %% note` as the event "A %% note").
      raw(line.text);
      continue;
    }

    const section = RE_SECTION.exec(t);
    if (section) {
      const name = section[1] ?? "";
      // a name may never contain a colon (`section S : T` reads as a
      // section and then a period-less event, which mermaid rejects)
      if (name.includes(":")) {
        raw(line.text);
        continue;
      }
      sectionCount += 1;
      items.push({ kind: "section", key: `s${sectionCount}`, name, periods: [], srcLine: n });
      continue;
    }

    // a continuation comes before the period rule: `: A : B` is two events
    // of the period above, not a period named ": A"
    const cont = RE_CONTINUE.exec(t);
    if (cont) {
      const events = readEvents(cont[1] ?? "");
      const period = lastPeriod();
      if (!events || !period) {
        raw(line.text);
        continue;
      }
      for (const text of events) {
        period.events.push({ key: "", text, srcLine: n });
      }
      continue;
    }

    // The period statement: a label (`[^#:\n]+`, never a colon) and its
    // events, split at `:` + a blank the way mermaid's lexer splits them.
    const colon = t.indexOf(":");
    const hash = t.indexOf("#");
    if (hash >= 0 && (colon < 0 || hash < colon)) {
      raw(line.text);
      continue;
    }
    if (colon < 0) {
      // a bare line is a period without its events (`2002`, `foo bar`)
      addPeriod({ kind: "period", key: "", period: t, events: [], srcLine: n }, n);
      continue;
    }
    const label = t.slice(0, colon).trim();
    const events = t.charAt(colon + 1) === " " ? readEvents(t.slice(colon + 1)) : null;
    if (label.length === 0 || !events) {
      raw(line.text);
      continue;
    }
    addPeriod(
      {
        kind: "period",
        key: "",
        period: label,
        events: events.map((text) => ({ key: "", text, srcLine: n })),
        srcLine: n,
      },
      n,
    );
  }

  // The event keys mirror mermaid's own ids (`ev:<period>.<n>`), given to
  // every event - including the ones a continuation line added - once the
  // document's periods are all numbered.
  for (const item of items) {
    const periods: TlPeriod[] = item.kind === "section" ? item.periods : item.kind === "period" ? [item] : [];
    for (const period of periods) {
      const index = period.key.replace(/^p/, "");
      period.events.forEach((event: { key: string }, i: number) => {
        event.key = `e${index}.${i + 1}`;
      });
    }
  }

  return { model: { kind: "timeline", title, titleLine, accTitle, accDescr, items } };
}

export function serializeTimeline(m: TimelineModel): string[] {
  const out: string[] = ["timeline"];
  const text = (v: string | null): boolean => v !== null && v.length > 0;
  if (m.title !== null) out.push(`    title ${m.title}`.trimEnd());
  if (text(m.accTitle)) out.push(`    accTitle: ${m.accTitle ?? ""}`);
  if (text(m.accDescr)) {
    const descr = m.accDescr ?? "";
    if (descr.includes("\n")) {
      out.push("    accDescr {");
      for (const l of descr.split("\n")) out.push(`        ${l}`.trimEnd());
      out.push("    }");
    } else {
      out.push(`    accDescr: ${descr}`);
    }
  }
  const periodLine = (p: TlPeriod, indent: string): void => {
    // every event of a period on its line: the drawing is the same as the
    // continuation form (`2004 : Facebook : Google`); a period without
    // events writes its label alone
    const tail = p.events.map((e) => e.text).join(" : ");
    out.push(tail.length > 0 ? `${indent}${p.period} : ${tail}` : `${indent}${p.period}`);
  };
  for (const item of m.items) {
    if (item.kind === "raw") {
      out.push(item.text);
    } else if (item.kind === "section") {
      out.push(`    section ${item.name}`);
      for (const p of item.periods) periodLine(p, "        ");
    } else {
      periodLine(item, "    ");
    }
  }
  return out;
}
