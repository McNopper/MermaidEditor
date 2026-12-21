// The sync controller: the single owner of the document state. Text edits
// flow text -> parse -> model -> render; visual ops flow model -> ops ->
// serialize -> text -> render. Whichever side the user drives updates the
// other; focus never changes hands (the non-driving pane is updated in
// place, never given focus).

import {
  parseDiagram,
  serializeDiagram,
  applyOp,
  docStats,
  allItems,
  blockLinkOf,
  blockStatementOf,
  blockStatements,
  gTaskByKey,
  gTitle,
  quadAxisEnd,
  quadAxisStart,
  quadPointByKey,
  quadQuadrant,
  quadTitle,
} from "../engine";
import type { MeDoc, MeOp } from "../engine/types";
import { TextPane } from "./textpane";
import { Canvas, type Selection } from "./canvas";
import { OutputPane } from "./outputpane";
import { PropsPanel } from "./props";
import type { DocStats } from "../engine/types";

/** One undoable step: the document before a visual op, or before a typing
 *  burst (text edits coalesce while the user keeps typing). */
interface HistoryEntry {
  doc: MeDoc;
  kind: "text" | "op";
  at: number;
}

/** Text edits within this window belong to the same undo step. */
const TEXT_COALESCE_MS = 1500;

/** Everything one open document owns - captured when its tab goes to the
 *  background and restored when the tab comes back. */
export interface DocState {
  text: string;
  doc: MeDoc | null;
  dirty: boolean;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  selection: Selection | null;
}

export interface SyncHandlers {
  onStatus: (st: {
    ok: boolean;
    error?: string;
    errorLine?: number;
    dirty: boolean;
    stats: DocStats | null;
    /** Set when a visual edit was rolled back (by-design guarantee). */
    rolledBack?: boolean;
  }) => void;
  onSelection: (sel: Selection | null) => void;
  onDirty: (dirty: boolean) => void;
}

export class Sync {
  doc: MeDoc | null = null;
  dirty = false;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private selection: Selection | null = null;
  private renderGen = 0;
  private renderPromise: Promise<void> = Promise.resolve();  /** Previous doc held while a visual edit's render is in flight. */
  private rollbackDoc: MeDoc | null = null;
  /** The text of the in-flight visual-edit render (rollback key). */
  private lastVisualText: string | null = null;

  /** Resolves when the currently requested render cycle has completed. */
  async renderSettled(): Promise<void> {
    await this.renderPromise;
  }

  readonly textPane: TextPane;
  readonly canvas: Canvas;
  readonly outputPane: OutputPane;
  private props: PropsPanel;
  private handlers: SyncHandlers;

  constructor(handlers: SyncHandlers) {
    this.handlers = handlers;
    this.textPane = new TextPane({
      onChange: (text) => this.textEdited(text),
      onCursor: () => undefined,
      onFocus: () => undefined,
    });
    this.canvas = new Canvas({
      onSelect: (sel) => this.selectionChanged(sel),
      onOp: (op) => this.canvasOp(op),
      onOps: (ops) => this.canvasOps(ops),
      onConnect: (from, to) => this.connect(from, to),
      onRendered: (info) => {
        // By-design guarantee: a VISUAL edit must never leave the app in an
        // error state. If the render of a visual edit fails, roll the edit
        // back so the document stays valid and rendered.
        if (
          !info.ok &&
          info.text !== undefined &&
          info.text === this.lastVisualText &&
          this.rollbackDoc
        ) {
          const prev = this.rollbackDoc;
          this.rollbackDoc = null;
          this.lastVisualText = null;
          this.doc = prev;
          this.textPane.setValue(serializeDiagram(prev));
          void this.renderAll(true);
          this.handlers.onStatus({
            ok: true,
            dirty: this.dirty,
            stats: docStats(prev),
            rolledBack: true,
          });
          return;
        }
        this.handlers.onStatus({
          ok: info.ok,
          error: info.error,
          errorLine: info.line,
          dirty: this.dirty,
          stats: this.doc ? docStats(this.doc) : null,
        });
        if (!info.ok && info.line) this.textPane.setErrorLine(info.line);
      },
    });
    this.outputPane = new OutputPane({
      onRendered: () => undefined,
    });
    this.props = new PropsPanel({
      onOp: (op) => this.canvasOp(op),
    });
    this.canvas.setOnZoom(() => undefined);
    // Test hook for the CDP driver (tools/ui-drive.mjs): lets the automated
    // UI tests read the canvas pan/zoom state directly. Not used by the app.
    (window as unknown as { __meCanvas?: Canvas }).__meCanvas = this.canvas;
    (window as unknown as { __meSync?: Sync }).__meSync = this;
  }

  // ---------------------------------------------------------- text -> model

  private textEdited(text: string): void {
    if (!this.doc) {
      // Bootstrap from an empty state: parse creates the doc.
      const parsed = parseDiagram(text);
      if (parsed.ok) {
        this.doc = parsed.doc;
        this.markDirty();
        void this.renderAll(false);
      }
      return;
    }
    const parsed = parseDiagram(text);
    if (!parsed.ok) {
      this.textPane.setErrorLine(parsed.error.line ?? null);
      this.handlers.onStatus({
        ok: false,
        error: parsed.error.message,
        errorLine: parsed.error.line,
        dirty: this.dirty,
        stats: docStats(this.doc),
      });
      return;
    }
    this.textPane.setErrorLine(null);
    // Text edits are history steps too (a typing burst coalesces into one
    // entry), so undo interleaves correctly with visual ops instead of
    // jumping back over everything typed since the last visual edit.
    this.pushHistory("text", this.doc);
    this.doc = parsed.doc;
    this.markDirty();
    // The text is the source here: no setValue (it would move the caret).
    void this.renderAll(false);
  }

  // ---------------------------------------------------------- history

  /** One undoable step: the document BEFORE a visual op or a typing burst. */
  private pushHistory(kind: "text" | "op", prevDoc: MeDoc): void {
    const last = this.undoStack[this.undoStack.length - 1];
    const now = Date.now();
    if (kind === "text" && last && last.kind === "text" && now - last.at < TEXT_COALESCE_MS) {
      // Same typing burst: the entry already holds the pre-burst state.
      last.at = now;
      return;
    }
    this.undoStack.push({ doc: prevDoc, kind, at: now });
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  // ---------------------------------------------------------- canvas -> model

  canvasOp(op: MeOp): void {
    this.canvasOps([op]);
  }

  /** Batch of visual ops as one undoable step (e.g. a palette drop). */
  canvasOps(ops: MeOp[]): void {
    if (!this.doc || ops.length === 0) return;
    const prev = this.doc;
    this.rollbackDoc = prev;
    this.pushHistory("op", prev);
    let doc = prev;
    for (const op of ops) doc = applyOp(doc, op);
    this.doc = doc;
    // A deleted selection must not linger (tb-delete would re-delete).
    for (const op of ops) {
      if (op.op === "delete" && this.selection && this.selection.key === op.key) {
        this.selection = null;
        this.canvas.setSelection(null);
      }
    }
    this.markDirty();
    void this.renderAll(true);
  }

  connect(from: string, to: string): void {
    const m = this.doc?.model;
    if (!m) return;
    switch (m.kind) {
      case "flowchart":
        this.canvasOp({ op: "addEdge", from, to });
        break;
      case "sequence":
        this.canvasOp({ op: "addMessage", from, to, label: "New message", arrow: "solid" });
        break;
      case "class":
        this.canvasOp({ op: "addRel", from, to, kind: "association" });
        break;
      case "state":
        this.canvasOp({ op: "addRel", from, to });
        break;
      case "er":
        this.canvasOp({
          op: "addRel",
          from,
          to,
          left: "exactlyOne",
          right: "zeroOrMore",
          identifying: true,
        });
        break;
      case "block":
        this.canvasOp({ op: "addBlockEdge", from, to });
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------- document ops

  /** Load a document from text (open / new / undo target). */
  loadText(text: string): void {
    const parsed = parseDiagram(text);
    // Any previous selection points into the OLD document — clear it, and
    // nothing in the new one counts as "just added".
    this.selection = null;
    this.canvas.setSelection(null);
    this.canvas.forgetKnown();
    if (!parsed.ok) {
      // Keep the text even when unparseable; canvas will show the error.
      this.textPane.setValue(text);
      this.textPane.setErrorLine(parsed.error.line ?? null);
      return;
    }
    this.doc = parsed.doc;
    this.textPane.setValue(text);
    this.textPane.setErrorLine(null);
    this.undoStack = [];
    this.redoStack = [];
    void this.renderAll(true);
  }

  currentText(): string {
    return this.textPane.getValue();
  }

  /** The document state as one value (multi-document tabs). */
  captureState(): DocState {
    return {
      text: this.textPane.getValue(),
      doc: this.doc,
      dirty: this.dirty,
      undoStack: [...this.undoStack],
      redoStack: [...this.redoStack],
      selection: this.selection,
    };
  }

  /** Swap in another tab's state. The text is the source: it is parsed
   *  again and the tab's history, dirty flag and selection come with it -
   *  the canvas forgets the old document's elements and re-maps. */
  restoreState(s: DocState): void {
    this.selection = null;
    this.canvas.setSelection(null);
    this.canvas.forgetKnown();
    const parsed = parseDiagram(s.text);
    this.textPane.setValue(s.text);
    this.doc = parsed.ok ? parsed.doc : s.doc;
    this.textPane.setErrorLine(parsed.ok ? null : (parsed.error.line ?? null));
    this.undoStack = [...s.undoStack];
    this.redoStack = [...s.redoStack];
    this.dirty = s.dirty;
    if (s.selection) {
      this.selection = s.selection;
      this.canvas.setSelection(s.selection);
    }
    this.handlers.onDirty(s.dirty);
    void this.renderAll(false);
  }

  markClean(): void {
    this.dirty = false;
    this.handlers.onDirty(false);
  }

  private markDirty(): void {
    if (!this.dirty) {
      this.dirty = true;
      this.handlers.onDirty(true);
    }
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev || !this.doc) return;
    this.redoStack.push({ doc: this.doc, kind: prev.kind, at: 0 });
    this.doc = prev.doc;
    this.textPane.setValue(serializeDiagram(prev.doc));
    void this.renderAll(true);
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next || !this.doc) return;
    this.undoStack.push({ doc: this.doc, kind: next.kind, at: 0 });
    this.doc = next.doc;
    this.textPane.setValue(serializeDiagram(next.doc));
    void this.renderAll(true);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  // ---------------------------------------------------------- rendering

  private async renderAll(withText: boolean): Promise<void> {
    if (!this.doc) return;
    ++this.renderGen;
    const run = async (): Promise<void> => {
      const text = serializeDiagram(this.doc as MeDoc);
      if (withText) this.textPane.setValue(text);
      // The serialize step may normalize whitespace: reflect once, quietly.
      if (!withText && text !== this.textPane.getValue()) {
        // Only rewrite when structure changed (never mid-typing).
        const typed = this.textPane.getValue();
        const typedParsed = parseDiagram(typed);
        const reserialized = typedParsed.ok ? serializeDiagram(typedParsed.doc) : "";
        if (reserialized !== typed) {
          this.textPane.setValue(text);
        }
      }
      await this.canvas.render(text, this.doc as MeDoc, { fit: false });
      this.outputPane.update(text);
      this.props.show(this.doc as MeDoc, this.selection);
      this.handlers.onStatus({
        ok: true,
        dirty: this.dirty,
        stats: docStats(this.doc as MeDoc),
      });
      // Keep selection highlight in the text (srcLine of the selected entity).
      this.updateTextHighlight();
    };
    const p = run().catch(() => undefined);
    this.renderPromise = p;
    await p;
  }

  private selectionChanged(sel: Selection | null): void {
    this.selection = sel;
    this.handlers.onSelection(sel);
    if (this.doc) this.props.show(this.doc, sel);
    this.updateTextHighlight();
  }

  /** Show the diagram's own form in the properties panel: the class
   *  definitions of a flowchart, or a quadrant chart's labels and axes. */
  showStyles(): void {
    this.canvas.setSelection(null);
    this.selectionChanged(null);
    if (this.doc) this.props.showStyles(this.doc);
  }

  private updateTextHighlight(): void {
    const sel = this.selection;
    const doc = this.doc;
    if (!sel || !doc) {
      this.textPane.setHighlightLines(null);
      return;
    }
    const line = srcLineOf(doc, sel);
    this.textPane.setHighlightLines(line ? [line] : null);
  }

  /** Selection sync from the other direction: text line -> canvas entity. */
  selectFromTextLine(line: number): void {
    if (!this.doc) return;
    const key = keyAtLine(this.doc, line);
    if (key) {
      this.canvas.setSelection(key);
      this.selectionChanged(key);
    }
  }
}

function srcLineOf(doc: MeDoc, sel: Selection): number | null {
  const m = doc.model;
  switch (m.kind) {
    case "flowchart":
      if (sel.kind === "node") return m.nodes.find((n) => n.id === sel.key)?.srcLine ?? null;
      if (sel.kind === "edge") return m.edges.find((e) => e.id === sel.key)?.srcLine ?? null;
      return m.groups.find((g) => g.id === sel.key)?.srcLine ?? null;
    case "sequence": {
      const p = m.participants.find((x) => x.id === sel.key);
      if (p) return p.srcLine;
      const item = allItems(m.items).find((i) => i.key === sel.key);
      return item && "srcLine" in item ? item.srcLine : null;
    }
    case "class":
      if (sel.kind === "node") return m.entities.find((e) => e.id === sel.key)?.srcLine ?? null;
      return m.rels.find((r) => r.key === sel.key)?.srcLine ?? null;
    case "state":
      if (sel.kind === "node") return m.entities.find((e) => e.id === sel.key)?.srcLine ?? null;
      return m.rels.find((r) => r.key === sel.key)?.srcLine ?? null;
    case "er":
      if (sel.kind === "node") return m.entities.find((e) => e.id === sel.key)?.srcLine ?? null;
      return m.rels.find((r) => r.key === sel.key)?.srcLine ?? null;
    case "mindmap":
      return findMmLine(m.root as MmSrcLine, sel.key);
    case "pie":
      return m.slices.find((s) => s.key === sel.key)?.srcLine ?? null;
    case "timeline": {
      if (sel.key === "title") return m.titleLine;
      for (const item of m.items) {
        if (item.kind === "raw") continue;
        if (item.key === sel.key) return item.srcLine;
        const periods = item.kind === "section" ? item.periods : [item];
        for (const p of periods) {
          if (p.key === sel.key) return p.srcLine;
          const event = p.events.find((e) => e.key === sel.key);
          if (event) return event.srcLine;
        }
      }
      return null;
    }
    case "gantt": {
      if (sel.key === "title") return gTitle(m)?.srcLine ?? null;
      const task = gTaskByKey(m, sel.key);
      if (task) return task.srcLine;
      const section = m.statements.find((s) => s.kind === "section" && s.key === sel.key);
      return section ? section.srcLine : null;
    }
    case "block": {
      const loc = blockStatementOf(m, sel.key);
      if (loc) return loc.stmt.srcLine;
      const link = blockLinkOf(m, sel.key);
      return link ? link.chain.srcLine : null;
    }
    case "quadrant": {
      // points are nodes; the title, the quadrant labels and the axis labels
      // (an end label: `<axis>/end`) are groups
      const point = quadPointByKey(m, sel.key);
      if (point) return point.srcLine;
      const quadrant = /^q([1-4])$/.exec(sel.key);
      if (quadrant) return quadQuadrant(m, Number(quadrant[1]) as 1 | 2 | 3 | 4)?.srcLine ?? null;
      if (sel.key === "title") return quadTitle(m)?.srcLine ?? null;
      const axisKey = /^(x|y)(\/end)?$/.exec(sel.key);
      if (!axisKey) return null;
      const axis = axisKey[1] === "x" ? "x" : "y";
      return (axisKey[2] ? quadAxisEnd(m, axis)?.srcLine : quadAxisStart(m, axis)?.srcLine) ?? null;
    }
    default:
      return null;
  }
}

interface MmSrcLine {
  key: string;
  srcLine: number;
  children: MmSrcLine[];
}

function findMmLine(
  root: MmSrcLine,
  key: string,
): number | null {
  if (root.key === key) return root.srcLine;
  for (const child of root.children) {
    const hit = findMmLine(child, key);
    if (hit !== null) return hit;
  }
  return null;
}

function keyAtLine(doc: MeDoc, line: number): Selection | null {
  const m = doc.model;
  switch (m.kind) {
    case "flowchart": {
      const node = m.nodes.find((n) => n.srcLine === line);
      if (node) return { kind: "node", key: node.id };
      const edge = m.edges.find((e) => e.srcLine === line);
      if (edge) return { kind: "edge", key: edge.id };
      const group = m.groups.find((g) => g.srcLine === line);
      if (group) return { kind: "group", key: group.id };
      return null;
    }
    case "sequence": {
      const p = m.participants.find((x) => x.srcLine === line);
      if (p) return { kind: "node", key: p.id };
      const item = allItems(m.items).find((i) => "srcLine" in i && i.srcLine === line);
      if (item && "key" in item && !("line" in item)) {
        // a frame's opener line selects the frame (its label box)
        if ("kind" in item) return { kind: "group", key: item.key };
        return { kind: "node", key: item.key };
      }
      return null;
    }
    case "quadrant": {
      const st = m.statements.find((s) => s.srcLine === line && s.kind !== "raw");
      if (!st) return null;
      // only the statement that draws is on the canvas (the last of its kind)
      if (st.kind === "point") return { kind: "node", key: st.key };
      if (st.kind === "title") return quadTitle(m) === st ? { kind: "group", key: "title" } : null;
      if (st.kind === "quadrant") {
        return quadQuadrant(m, st.n) === st ? { kind: "group", key: `q${st.n}` } : null;
      }
      if (st.kind === "axis") return { kind: "group", key: `${st.axis}${st.end ? "/end" : ""}` };
      return null;
    }
    case "timeline": {
      for (const item of m.items) {
        if (item.kind === "raw") continue;
        const periods = item.kind === "section" ? item.periods : [item];
        if (item.kind === "section" && item.srcLine === line) return { kind: "group", key: item.key };
        for (const p of periods) {
          if (p.srcLine === line) return { kind: "node", key: p.key };
          const event = p.events.find((e) => e.srcLine === line);
          if (event) return { kind: "node", key: event.key };
        }
      }
      return null;
    }
    case "gantt": {
      const st = m.statements.find((s) => s.srcLine === line && s.kind !== "raw");
      if (!st) return null;
      if (st.kind === "task") return { kind: "node", key: st.key };
      if (st.kind === "section") return { kind: "group", key: st.key };
      if (st.kind === "title") return { kind: "group", key: "title" };
      return null;
    }
    case "block": {
      for (const s of blockStatements(m.items)) {
        if (s.srcLine !== line || s.kind === "raw") continue;
        // a chain line selects the block it declares; the composite and a
        // space cell are their own statements
        if (s.kind === "chain") return { kind: "node", key: s.first.id };
        if (s.kind === "composite") return { kind: "group", key: s.key };
        if (s.kind === "space") return { kind: "node", key: s.key };
        return null;
      }
      return null;
    }
    default:
      return null;
  }
}
