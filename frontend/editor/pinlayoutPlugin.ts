// The editor's layout plugin: mermaid 13's built-in `layered` engine plus
// the engine's pin post-pass. Registered under a name and selected through
// `layout`, so every render (canvas AND output pane) honours the official
// `A@{ x, y }` pins: mermaid itself warns LAYOUT_PIN_IGNORED and draws the
// node at its auto-layout position. With the plugin, pinned nodes sit
// where the author put them and mermaid routes their edges, draws the
// arrowheads at the right sides, places the labels and sizes the viewBox.

import { layered, type LayoutEngine, type LayoutGraph } from "@mermaid-js/core/layout";
import { applyPinsToModel } from "../engine/pinlayout";
import type { PortPin } from "../engine/types";

export const PIN_LAYOUT = "mermaid-editor-pin";

/** Connection choices (`%% me-port` comments) for the document being
 *  rendered. Mermaid's own parser does not carry comments into the layout
 *  graph, so the renderers hand them over here right before
 *  `mermaid.render` (canvas and output pane alike). */
let currentPortPins: readonly PortPin[] = [];

export function setLayoutPortPins(pins: readonly PortPin[]): void {
  currentPortPins = pins;
}

const engine: LayoutEngine = (graph: LayoutGraph, ctx) => {
  const model = layered(graph, ctx);
  applyPinsToModel(graph, model, currentPortPins);
  return model;
};

let registered = false;

/** Register the pin-aware layout once on the mermaid API. */
export function registerPinLayout(api: {
  registerLayoutLoaders: (loaders: Array<{
    name: string;
    loader: () => Promise<LayoutEngine>;
    supports?: readonly "pin"[];
  }>) => void;
}): void {
  if (registered) return;
  api.registerLayoutLoaders([
    { name: PIN_LAYOUT, loader: () => Promise.resolve(engine), supports: ["pin"] },
  ]);
  registered = true;
}
