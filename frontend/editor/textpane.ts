// The text pane: CodeMirror 6 with mermaid's own language service - live
// diagnostics, completion, hover and per-type highlighting - through the
// official `@mermaid-js/language-service-codemirror` extension (the
// established library for this job; the hand-rolled highlighter it
// replaces went with it). The pane keeps its small API - value in/out, the
// parse-error line, the selected-entity line, focus - so the sync
// controller and the UI test driver speak to it unchanged.

import { basicSetup } from "codemirror";
import { Decoration, EditorView, keymap, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { mermaid } from "@mermaid-js/language-service-codemirror";

export interface TextPaneHandlers {
  onChange: (text: string) => void;
  onCursor: (line: number, col: number) => void;
  onFocus: () => void;
}

/** Line marks the app paints over the language service's own: the parse
 *  error line and the selected entity's line. */
interface LineMarks {
  errorLine: number | null;
  highlight: number[];
}

const markLine = Decoration.line({ class: "hl-err" });
const selLine = Decoration.line({ class: "hl-sel" });

function marksField(): StateField<DecorationSet> {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(deco, tr) {
      let marks = deco.map(tr.changes);
      for (const eff of tr.effects) {
        if (!eff.is(setMarks)) continue;
        const at = eff.value;
        const ranges = [];
        for (let n = 1; n <= tr.state.doc.lines; n++) {
          const line = tr.state.doc.line(n);
          if (n === at.errorLine) ranges.push(markLine.range(line.from));
          else if (at.highlight.includes(n)) ranges.push(selLine.range(line.from));
        }
        marks = Decoration.set(ranges, true);
      }
      return marks;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

const setMarks = StateEffect.define<LineMarks>();

export class TextPane {
  private view: EditorView;
  private lang = new Compartment();
  private marks = marksField();
  private errorLine: number | null = null;
  private highlightLines: number[] = [];
  private handlers: TextPaneHandlers;
  private suppress = false;
  private debounceTimer: number | null = null;
  private pending = "";
  private debounceMs = 250;

  constructor(handlers: TextPaneHandlers) {
    this.handlers = handlers;
    const mount = document.getElementById("me-text") ?? document.body;
    this.view = new EditorView({
      parent: mount,
      state: EditorState.create({
        doc: "",
        extensions: [
          // Undo/redo belong to the app's history (it interleaves text
          // edits with visual ops) - consume them here so CodeMirror's own
          // history never races it; the event still bubbles to the app.
          keymap.of([
            { key: "Mod-z", run: () => true },
            { key: "Mod-y", run: () => true },
            { key: "Mod-Shift-z", run: () => true },
            indentWithTab,
          ]),
          basicSetup,
          indentUnit.of("  "),
          this.lang.of([]),
          this.marks,
          EditorView.updateListener.of((u) => this.updated(u)),
        ],
      }),
    });
    // The language service loads every installed diagram's support before
    // the first snapshot; the compartment keeps the editor alive while it
    // does.
    void mermaid().then((ext) => {
      this.view.dispatch({ effects: this.lang.reconfigure(ext) });
      this.pushMarks();
    });
    // Test hook for the CDP driver (tools/ui-drive.mjs): its typing path
    // replaces the document as one user edit. Not used by the app.
    (window as unknown as { __meTextPane?: TextPane }).__meTextPane = this;
  }

  private updated(u: ViewUpdate): void {
    if (this.suppress) return;
    if (u.docChanged) {
      this.scheduleChange(this.view.state.doc.toString());
    }
    if (u.selectionSet || u.docChanged) this.reportCursor();
    if (u.focusChanged && this.view.hasFocus) this.handlers.onFocus();
  }

  private scheduleChange(text: string): void {
    this.pending = text;
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      this.handlers.onChange(this.pending);
    }, this.debounceMs);
  }

  /** Flush a pending debounced change immediately (e.g. before saving). */
  flush(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
      this.handlers.onChange(this.pending);
    }
  }

  setValue(text: string): void {
    const state = this.view.state;
    if (state.doc.toString() === text) {
      this.pushMarks();
      return;
    }
    // The caret maps through the change (a full replace keeps it clamped
    // to the new text), so undo/redo and visual edits do not jump it.
    this.suppress = true;
    this.view.dispatch({
      changes: { from: 0, to: state.doc.length, insert: text },
      selection: state.selection,
    });
    this.suppress = false;
    this.pushMarks();
  }

  getValue(): string {
    return this.view.state.doc.toString();
  }

  setErrorLine(line: number | null): void {
    this.errorLine = line;
    this.pushMarks();
  }

  setHighlightLines(lines: number[] | null): void {
    this.highlightLines = [...(lines ?? [])];
    this.pushMarks();
  }

  focus(): void {
    this.view.focus();
  }

  /** The test driver's typing path: replace the document as one user edit
   *  (change event included). Not used by the app. */
  applyEdit(text: string): void {
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text } });
    this.scheduleChange(text);
  }

  /** The test driver's typing path: one ranged edit as a user edit. Not
   *  used by the app. */
  editRange(from: number, to: number, insert: string): void {
    this.view.dispatch({ changes: { from, to, insert } });
    this.scheduleChange(this.view.state.doc.toString());
  }

  /** The test driver's caret path: the character offsets of the selection. */
  selection(): { from: number; to: number } {
    const r = this.view.state.selection.main;
    return { from: r.from, to: r.to };
  }

  /** The test driver's caret path: set the selection (character offsets). */
  setSelection(from: number, to: number): void {
    const max = this.view.state.doc.length;
    const f = Math.min(from, max);
    this.view.dispatch({ selection: { anchor: f, head: Math.min(to, max) } });
    this.view.focus();
  }

  private pushMarks(): void {
    this.view.dispatch({
      effects: setMarks.of({ errorLine: this.errorLine, highlight: this.highlightLines }),
    });
  }

  private reportCursor(): void {
    const head = this.view.state.selection.main.head;
    const line = this.view.state.doc.lineAt(head);
    this.handlers.onCursor(line.number, head - line.from + 1);
  }
}
