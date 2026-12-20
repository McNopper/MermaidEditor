// The wire contract between the page and the Rust shell. Types only - the
// bridge is the only module that crosses it at runtime.

export interface SettingsData {
  path: string | null;
}
export interface AppSettings {
  skin: "light" | "dark" | "system";
  paneRatio: number;
  /** Last dragged splitter widths (px); restored on the next start. */
  paneWidths?: { text?: number; canvas?: number };
  recents: string[];
  panels: { visual: boolean; output: boolean; text: boolean; palette?: boolean };
  /** Snap element drags to the grid (View menu; default off). */
  snap?: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  skin: "system",
  paneRatio: 0.6,
  recents: [],
  panels: { visual: true, output: true, text: true },
};

/** One entry of the native application menu (built by the page through the
 * bridge with the established Tauri menu API). */
export type MenuItemSpec =
  | { kind: "sep" }
  | {
      kind: "item";
      label: string;
      enabled?: boolean;
      action?: () => void;
    }
  | {
      kind: "check";
      label: string;
      checked?: boolean;
      enabled?: boolean;
      action?: () => void;
    }
  | {
      kind: "sub";
      label: string;
      enabled?: boolean;
      children: MenuItemSpec[];
    };
