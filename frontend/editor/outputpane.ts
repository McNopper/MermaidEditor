// The rendered-output panel: the pristine mermaid render of the current
// text - no editor overlays, no pin transforms - so the user always sees
// exactly what mermaid itself produces from the source.

import mermaid from "mermaid";
import { ensureMermaid } from "./themes";
import { setLayoutPortPins } from "./pinlayoutPlugin";
import { extractPortPins } from "../engine";

export interface OutputPaneHandlers {
  onRendered: (info: { ok: boolean }) => void;
}

export class OutputPane {
  private el: HTMLElement;
  private errorEl: HTMLElement;
  private handlers: OutputPaneHandlers;
  private gen = 0;
  private lastText: string | null = null;
  private pending: string | null = null;
  private timer: number | null = null;

  constructor(handlers: OutputPaneHandlers) {
    this.handlers = handlers;
    this.el = document.getElementById("me-output") as HTMLElement;
    this.errorEl = document.getElementById("me-output-error") as HTMLElement;
  }

  /** Update the output render (debounced - it is a mirror, not the editor). */
  update(text: string): void {
    if (text === this.lastText) return;
    this.pending = text;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.renderNow();
    }, 300);
  }

  private async renderNow(): Promise<void> {
    const text = this.pending;
    if (text === null || text === this.lastText) return;
    const myGen = ++this.gen;
    ensureMermaid();
    try {
      setLayoutPortPins(extractPortPins(text));
      const result = await mermaid.render(`me-out-${myGen}`, text);
      if (myGen !== this.gen) return;
      this.el.innerHTML = result.svg;
      const svg = this.el.querySelector("svg");
      if (svg) {
        // Keep the root style (mermaid 13 theme variables live there) and
        // only make the output shrink to the pane.
        svg.style.maxWidth = "100%";
        svg.style.height = "auto";
      }
      this.errorEl.hidden = true;
      this.lastText = text;
      this.handlers.onRendered({ ok: true });
    } catch {
      if (myGen !== this.gen) return;
      // The canvas panel already reports the error; the output pane just
      // keeps its last good render.
      this.handlers.onRendered({ ok: false });
    }
  }

  clear(): void {
    this.gen++;
    this.el.innerHTML = "";
    this.errorEl.hidden = true;
    this.lastText = null;
    this.pending = null;
  }

  invalidate(): void {
    this.lastText = null;
    this.gen++;
    if (this.pending !== null) void this.renderNow();
  }
}
