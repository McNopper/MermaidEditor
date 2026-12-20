// The text pane: a plain textarea with a line-number gutter and an underlay
// that paints the syntax-highlighted source (the textarea text itself is
// transparent), plus error and selection line marks.

import { highlightDocument } from "./highlight";

export interface TextPaneHandlers {
  onChange: (text: string) => void;
  onCursor: (line: number, col: number) => void;
  onFocus: () => void;
}

export class TextPane {
  private el: HTMLTextAreaElement;
  private gutter: HTMLElement;
  private underlay: HTMLElement;
  private errorLine: number | null = null;
  private highlightLines: Set<number> = new Set();
  private handlers: TextPaneHandlers;
  private suppress = false;
  private debounceTimer: number | null = null;
  private pending = "";
  private debounceMs = 250;

  constructor(handlers: TextPaneHandlers) {
    this.handlers = handlers;
    this.el = document.getElementById("me-text") as HTMLTextAreaElement;
    this.gutter = document.getElementById("me-gutter") as HTMLElement;
    this.underlay = document.getElementById("me-text-underlay") as HTMLElement;

    this.el.addEventListener("input", () => {
      if (this.suppress) return;
      this.scheduleChange(this.el.value);
      this.updateGutter();
      this.renderUnderlay();
      this.reportCursor();
    });
    this.el.addEventListener("scroll", () => this.syncScroll());
    this.el.addEventListener("keyup", () => this.reportCursor());
    this.el.addEventListener("click", () => this.reportCursor());
    this.el.addEventListener("focus", () => this.handlers.onFocus());
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const s = this.el.selectionStart;
        const t = this.el.selectionEnd;
        this.el.setRangeText("  ", s, t, "end");
        this.scheduleChange(this.el.value);
      }
    });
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
    const el = this.el;
    const prevScroll = el.scrollTop;
    const prevLeft = el.scrollLeft;
    // Keep the caret where it was (clamped to the new text): undo/redo and
    // visual edits rewrite the whole value, and a reset caret would jump
    // to the end on every Ctrl+Z.
    const hadFocus = document.activeElement === el;
    const selStart = el.selectionStart;
    const selEnd = el.selectionEnd;
    this.suppress = true;
    el.value = text;
    this.suppress = false;
    if (hadFocus) {
      const max = el.value.length;
      const s = Math.min(selStart, max);
      const e = Math.min(selEnd, max);
      try {
        el.setSelectionRange(s, e);
      } catch {
        /* not focusable */
      }
    }
    el.scrollTop = prevScroll;
    el.scrollLeft = prevLeft;
    this.updateGutter();
    this.renderUnderlay();
  }

  getValue(): string {
    return this.el.value;
  }

  setErrorLine(line: number | null): void {
    this.errorLine = line;
    this.updateGutter();
    this.renderUnderlay();
  }

  setHighlightLines(lines: number[] | null): void {
    this.highlightLines = new Set(lines ?? []);
    this.updateGutter();
    this.renderUnderlay();
  }

  focus(): void {
    this.el.focus();
  }

  private reportCursor(): void {
    const upto = this.el.value.slice(0, this.el.selectionStart);
    const lines = upto.split("\n");
    this.handlers.onCursor(lines.length, (lines[lines.length - 1]?.length ?? 0) + 1);
  }

  private updateGutter(): void {
    const count = this.el.value.split("\n").length;
    const parts: string[] = [];
    for (let i = 1; i <= count; i++) {
      const cls =
        i === this.errorLine ? "ln-err" : this.highlightLines.has(i) ? "ln-sel" : "";
      parts.push(cls ? `<span class="${cls}">${i}</span>` : String(i));
    }
    this.gutter.innerHTML = parts.join("\n");
    this.syncScroll();
  }

  private renderUnderlay(): void {
    const lines = highlightDocument(this.el.value);
    const parts = lines.map((line, i) => {
      const n = i + 1;
      const inner = line.html.length > 0 ? line.html : "";
      if (n === this.errorLine) return `<span class="hl-err">${inner}</span>`;
      if (this.highlightLines.has(n)) return `<span class="hl-sel">${inner}</span>`;
      return inner;
    });
    this.underlay.innerHTML = parts.join("\n");
    this.syncScroll();
  }

  private syncScroll(): void {
    this.underlay.scrollTop = this.el.scrollTop;
    this.underlay.scrollLeft = this.el.scrollLeft;
    this.gutter.scrollTop = this.el.scrollTop;
  }
}
