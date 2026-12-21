// The bridge: the ONLY module allowed to import @tauri-apps/* (the D-rule
// from the reference architecture). Everything the page needs from the shell
// goes through these typed wrappers.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Menu,
  Submenu,
  MenuItem,
  CheckMenuItem,
  PredefinedMenuItem,
} from "@tauri-apps/api/menu";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { AppSettings, MenuItemSpec } from "../contract/messages";

export interface DropHandlers {
  onEnter: () => void;
  onLeave: () => void;
  onDrop: (paths: string[]) => void;
}

export const bridge = {
  openDialog(): Promise<string | null> {
    return invoke<string | null>("open_dialog");
  },
  saveDialog(defaultName: string): Promise<string | null> {
    return invoke<string | null>("save_dialog", { defaultName });
  },
  readFile(path: string): Promise<string> {
    return invoke<string>("read_text_file", { path });
  },
  writeFile(path: string, content: string): Promise<void> {
    return invoke<void>("write_text_file", { path, content });
  },
  loadSettings(): Promise<string | null> {
    return invoke<string | null>("settings_load");
  },
  saveSettings(json: string): Promise<void> {
    return invoke<void>("settings_save", { json });
  },
  copyToClipboard(text: string): Promise<void> {
    return invoke<void>("clipboard_write", { text });
  },
  setWindowTitle(title: string): Promise<void> {
    return invoke<void>("set_window_title", { title });
  },
  setTitle(title: string): void {
    void this.setWindowTitle(title);
  },
  setDirty(dirty: boolean): Promise<void> {
    return invoke<void>("set_dirty", { dirty });
  },
  requestClose(): Promise<void> {
    return invoke<void>("request_close");
  },
  writeBinaryFile(path: string, base64Data: string): Promise<void> {
    return invoke<void>("write_binary_file", { path, base64Data });
  },
  /** The About credits text (app line, engines, third-party licenses). */
  readCredits(): Promise<string> {
    return invoke<string>("read_credits");
  },
  /**
   * Native application menu (established Tauri menu API): the page builds
   * the tree with JS action callbacks and installs it as the window's
   * classical menu bar. Rebuild on state changes for fresh checkmarks.
   */
  async setApplicationMenu(
    top: Array<{ label: string; items: MenuItemSpec[] }>,
  ): Promise<void> {
    const buildItems = async (
      specs: MenuItemSpec[],
    ): Promise<(MenuItem | CheckMenuItem | PredefinedMenuItem)[]> => {
      const out: (MenuItem | CheckMenuItem | PredefinedMenuItem)[] = [];
      for (const spec of specs) {
        if (spec.kind === "sep") {
          out.push(await PredefinedMenuItem.new({ item: "Separator" }));
        } else if (spec.kind === "check") {
          out.push(
            await CheckMenuItem.new({
              text: spec.label,
              checked: spec.checked ?? false,
              enabled: spec.enabled !== false,
              action: () => spec.action?.(),
            }),
          );
        } else if (spec.kind === "sub") {
          out.push(
            await Submenu.new({
              text: spec.label,
              enabled: spec.enabled !== false,
              items: await buildItems(spec.children),
            }),
          );
        } else {
          out.push(
            await MenuItem.new({
              text: spec.label,
              enabled: spec.enabled !== false,
              action: () => spec.action?.(),
            }),
          );
        }
      }
      return out;
    };
    const submenus = await Promise.all(
      top.map(async (t) =>
        Submenu.new({ text: t.label, items: await buildItems(t.items) }),
      ),
    );
    const menu = await Menu.new({ items: submenus });
    await menu.setAsAppMenu();
  },
  /** The shell blocked a close request because the document is dirty. */
  onConfirmClose(handler: () => void): Promise<() => void> {
    return listen("me:confirm-close", () => handler());
  },
  /** The file the shell was asked to open - the launch argument, or one a
   *  second launch handed over. Taken once; null when nothing waits. */
  takeLaunchFile(): Promise<string | null> {
    return invoke<string | null>("take_launch_file");
  },
  /** A second launch handed a file to this (already running) window. */
  onOpenPath(handler: (path: string) => void): Promise<() => void> {
    return listen<string>("me:open-path", (event) => handler(event.payload));
  },
  async watchDragDrop(handlers: DropHandlers): Promise<void> {
    await getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "enter") {
        const paths = event.payload.paths;
        if (paths && paths.length > 0) handlers.onEnter();
      } else if (event.payload.type === "leave") {
        handlers.onLeave();
      } else if (event.payload.type === "drop") {
        handlers.onDrop(event.payload.paths);
      }
    });
  },
};

export async function loadSettings(): Promise<AppSettings> {
  const raw = await bridge.loadSettings();
  if (!raw) {
    return { skin: "system", paneRatio: 0.6, recents: [], panels: { visual: true, output: true, text: true }, snap: false };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      skin: parsed.skin === "light" || parsed.skin === "dark" ? parsed.skin : "system",
      paneRatio: typeof parsed.paneRatio === "number" ? parsed.paneRatio : 0.6,
      recents: Array.isArray(parsed.recents) ? parsed.recents.slice(0, 10) : [],
      panels: {
        visual: parsed.panels?.visual !== false,
        output: parsed.panels?.output !== false,
        text: parsed.panels?.text !== false,
      },
      snap: parsed.snap === true,
      paneWidths:
        parsed.paneWidths && typeof parsed.paneWidths === "object"
          ? {
              text: typeof parsed.paneWidths.text === "number" ? parsed.paneWidths.text : undefined,
              canvas: typeof parsed.paneWidths.canvas === "number" ? parsed.paneWidths.canvas : undefined,
            }
          : undefined,
    };
  } catch {
    return { skin: "system", paneRatio: 0.6, recents: [], panels: { visual: true, output: true, text: true }, snap: false };
  }
}

export function saveSettings(settings: AppSettings): Promise<void> {
  return bridge.saveSettings(JSON.stringify(settings));
}
