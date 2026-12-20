// Skins and the mermaid theme that follows them.

import mermaid from "mermaid";
import { PIN_LAYOUT, registerPinLayout } from "./pinlayoutPlugin";

export type Skin = "light" | "dark" | "system";

let current: Skin = "system";

export function applySkin(skin: Skin): void {
  current = skin;
  if (skin === "system") {
    delete document.body.dataset.skin;
  } else {
    document.body.dataset.skin = skin;
  }
}

export function currentSkin(): Skin {
  return current;
}

export function effectiveDark(): boolean {
  if (current === "dark") return true;
  if (current === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

let initialized = false;

/** Initialize mermaid once; safe to call before every render as well. */
export function ensureMermaid(): void {
  const theme = effectiveDark() ? "dark" : "default";
  // The pin-aware layout (see pinlayoutPlugin.ts): official `A@{ x, y }`
  // pins position their nodes and mermaid routes their edges itself.
  registerPinLayout(mermaid);
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme,
    layout: PIN_LAYOUT,
    flowchart: { useMaxWidth: false },
    architecture: { useMaxWidth: false },
    // Keep the SVG at natural size so pan/zoom math is in svg user units.
  });
  initialized = true;
}

export function mermaidReady(): boolean {
  return initialized;
}
