// The application shell: toolbar, file management (open/save/save-as,
// .mmd/.mermaid/.md), panel visibility, menus, skins, export, shortcuts,
// drag-and-drop and the unsaved-changes guard.

import {
  bridge,
  loadSettings,
  saveSettings,
} from "../bridge/bridge";
import type { AppSettings, MenuItemSpec } from "../contract/messages";import { DIAGRAM_TYPES, templateFor, findMermaidFence, docStats, FC_SHAPE_INFO, NAMED_SHAPES, PALETTE_NAMED_SHORTS, namedShape } from "../engine";
import type { DiagramType, Pt } from "../engine/types";
import { applySkin, effectiveDark, ensureMermaid, type Skin } from "./themes";
import { Sync, type DocState } from "./sync";
import { Palette, installCanvasDrop } from "./palette";
import { installChromeIcons } from "./icons";

export async function startApp(): Promise<void> {
  const settings = await loadSettings();

  const $ = <T extends HTMLElement>(id: string): T =>
    document.getElementById(id) as T;

  const sync = new Sync({
    onStatus: (st) => {
      const stateEl = $("st-state");
      if (st.rolledBack) {
        stateEl.textContent = "The last visual change produced invalid mermaid and was rolled back";
        stateEl.className = "error";
      } else if (!st.ok) {
        stateEl.textContent = `Error: ${st.error ?? "render failed"}`;
        stateEl.className = "error";
      } else {
        stateEl.textContent = "Synced";
        stateEl.className = "ok";
      }
      updateCounts(st.stats);
    },
    onSelection: () => updateToolbarState(),
    onDirty: (dirty) => {
      void bridge.setDirty(dirty);
      $("tb-dirty").hidden = !dirty;
      updateTitle();
      void updateToolbarState();
      renderTabs();
    },
  });

  // ------------------------------------------------------------ state

  let filePath: string | null = null;
  const settings_: AppSettings = settings;

  /** One open document tab. The ACTIVE tab's state lives in `sync`; every
   *  other tab's is captured here (multi-document tabs). */
  interface Tab {
    label: string;
    path: string | null;
    state: DocState | null;
  }
  const tabs: Tab[] = [];
  let activeTab = -1;

  const emptyState = (): DocState => ({
    text: "",
    doc: null,
    dirty: false,
    undoStack: [],
    redoStack: [],
    selection: null,
  });

  const tabLabel = (path: string | null): string =>
    path ? (path.replace(/\\/g, "/").split("/").pop() ?? "Untitled") : "Untitled";

  function renderTabs(): void {
    const list = $("me-tab-list");
    list.innerHTML = "";
    tabs.forEach((t, i) => {
      const el = document.createElement("div");
      el.className = "me-tab" + (i === activeTab ? " active" : "");
      el.title = t.path ?? "Untitled";
      const name = document.createElement("span");
      name.className = "me-tab-name";
      name.textContent = t.label;
      el.appendChild(name);
      const dirty = document.createElement("span");
      dirty.className = "me-tab-dirty";
      dirty.textContent = "\u25cf";
      dirty.hidden = !(i === activeTab ? sync.dirty : (t.state?.dirty ?? false));
      el.appendChild(dirty);
      const close = document.createElement("span");
      close.className = "me-tab-close";
      close.textContent = "\u00d7";
      close.title = "Close tab";
      close.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void closeTab(i);
      });
      el.appendChild(close);
      el.addEventListener("click", () => switchTab(i));
      list.appendChild(el);
    });
  }

  function switchTab(i: number): void {
    if (i === activeTab || i < 0 || i >= tabs.length) return;
    sync.textPane.flush();
    const from = tabs[activeTab];
    const to = tabs[i];
    if (!from || !to) return;
    from.state = sync.captureState();
    from.path = filePath;
    activeTab = i;
    filePath = to.path;
    sync.restoreState(to.state ?? emptyState());
    updateTitle();
    void updateToolbarState();
    renderTabs();
    window.setTimeout(() => sync.canvas.fitToContent(), 250);
  }

  function adoptTab(label: string, path: string | null, text: string): void {
    sync.textPane.flush();
    const from = tabs[activeTab];
    if (from) {
      from.state = sync.captureState();
      from.path = filePath;
    }
    tabs.push({ label, path, state: null });
    activeTab = tabs.length - 1;
    filePath = path;
    sync.loadText(text);
    sync.markClean();
    updateTitle();
    void updateToolbarState();
    renderTabs();
    window.setTimeout(() => sync.canvas.fitToContent(), 350);
  }

  /** A clean, pathless tab is a stand-in for "no document": opening fills
   *  it instead of stacking another tab over nothing. */
  function openDocument(label: string, path: string | null, text: string): void {
    const existing = tabs.findIndex((t) => path !== null && t.path === path);
    if (existing >= 0) {
      switchTab(existing);
      return;
    }
    const active = tabs[activeTab];
    if (active && filePath === null && !sync.dirty) {
      active.label = label;
      active.path = path;
      active.state = null;
      filePath = path;
      sync.loadText(text);
      sync.markClean();
      updateTitle();
      void updateToolbarState();
      renderTabs();
      window.setTimeout(() => sync.canvas.fitToContent(), 350);
      return;
    }
    adoptTab(label, path, text);
  }

  async function closeTab(i: number): Promise<void> {
    if (i < 0 || i >= tabs.length) return;
    if (i !== activeTab) switchTab(i);
    if (sync.dirty) {
      const choice = await confirmUnsaved();
      if (choice === "cancel") return;
      if (choice === "save") {
        await saveFlow();
        if (sync.dirty) return; // Save As was cancelled
      }
    }
    tabs.splice(i, 1);
    if (tabs.length === 0) {
      tabs.push({ label: "Untitled", path: null, state: null });
      activeTab = 0;
      filePath = null;
      sync.loadText(templateFor("flowchart") ?? "flowchart TD");
      sync.markClean();
    } else {
      activeTab = Math.min(i, tabs.length - 1);
      const to = tabs[activeTab];
      if (to) {
        filePath = to.path;
        sync.restoreState(to.state ?? emptyState());
      }
    }
    updateTitle();
    void updateToolbarState();
    renderTabs();
    window.setTimeout(() => sync.canvas.fitToContent(), 250);
  }

  const fileBase = (): string => {
    if (!filePath) return "diagram";
    const base = filePath.replace(/\\/g, "/").split("/").pop() ?? "diagram";
    return base.replace(/\.(mmd|mermaid|md|txt)$/i, "");
  };

  function updateTitle(): void {
    const name = filePath ? fileBase() : "Untitled";
    const dirty = sync.dirty ? "● " : "";
    bridge.setTitle(`${dirty}${name} — MermaidEditor`);
    $("tb-title").textContent = name;
  }

  function updateCounts(stats: ReturnType<typeof docStats> | null): void {
    const typeEl = $("st-type");
    const tierEl = $("st-tier");
    const countsEl = $("st-counts");
    if (!sync.doc) {
      typeEl.textContent = "–";
      tierEl.textContent = "";
      countsEl.textContent = "";
      return;
    }
    const meta = DIAGRAM_TYPES.find((t) => t.type === sync.doc?.type);
    typeEl.textContent = meta?.label ?? sync.doc.type;
    tierEl.textContent = meta?.tier === "visual" ? "visual editing" : "live preview";
    if (stats) {
      countsEl.textContent = `${stats.nodes} nodes · ${stats.edges} edges` +
        (stats.extra > 0 ? ` · ${stats.extra} verbatim` : "");
    } else {
      countsEl.textContent = "";
    }
  }

  async function updateToolbarState(): Promise<void> {
    const m = sync.doc?.model;
    const tier = sync.doc?.tier ?? "preview";
    const kind = m?.kind;
    const connectable =
      kind === "flowchart" || kind === "sequence" || kind === "class" || kind === "state" || kind === "er" || kind === "block";
    ($("tb-connect") as HTMLButtonElement).disabled = !connectable;
    ($("tb-addnode") as HTMLButtonElement).disabled = tier !== "visual";
    ($("tb-delete") as HTMLButtonElement).disabled = !sync.canvas.selection;
    ($("tb-undo") as HTMLButtonElement).disabled = !sync.canUndo();
    ($("tb-redo") as HTMLButtonElement).disabled = !sync.canRedo();
    ($("tb-save") as HTMLButtonElement).disabled = false;
    palette.refresh(sync.doc);
    await rebuildNativeMenu();
  }

  // ------------------------------------------------------------ menus

  const menuLayer = $("me-menu-layer");

  function closeMenus(): void {
    menuLayer.classList.remove("open");
    menuLayer.innerHTML = "";
  }

  menuLayer.addEventListener("click", () => closeMenus());

  function openMenu(anchor: HTMLElement, build: (box: HTMLElement) => void): void {
    closeMenus();
    const box = document.createElement("div");
    box.className = "me-menu";
    build(box);
    menuLayer.appendChild(box);
    menuLayer.classList.add("open");
    const r = anchor.getBoundingClientRect();
    box.style.left = `${r.left}px`;
    box.style.top = `${r.bottom + 4}px`;
  }

  function menuItem(box: HTMLElement, label: string, action: () => void, hint?: string): void {
    const btn = document.createElement("button");
    btn.textContent = label;
    if (hint) {
      const small = document.createElement("small");
      small.textContent = hint;
      btn.appendChild(small);
    }
    btn.addEventListener("click", () => {
      closeMenus();
      action();
    });
    box.appendChild(btn);
  }

  // ------------------------------------------------------------ files

  async function openPath(path: string): Promise<void> {
    try {
      let content = await bridge.readFile(path);
      if (/\.md$/i.test(path)) {
        const fence = findMermaidFence(content);
        if (fence) {
          content = fence.text;
        } else {
          await showErrorModal(
            "No Mermaid block",
            `“${fileBase()}” contains no \`\`\`mermaid fenced block to edit.`,
          );
          return;
        }
      }
      openDocument(tabLabel(path), path, content);
      rememberRecent(path);
    } catch (e) {
      await showErrorModal("Open failed", String(e));
    }
  }
  async function openDialogFlow(): Promise<void> {
    const path = await bridge.openDialog();
    if (path) await openPath(path);
  }

  async function saveTo(path: string): Promise<void> {
    sync.textPane.flush();
    const text = sync.currentText();
    if (/\.md$/i.test(path)) {
      const current = await bridge.readFile(path);
      const fence = findMermaidFence(current);
      if (fence) {
        await bridge.writeFile(path, fence.implant(text));
      } else {
        const md = `# ${fileBase()}\n\n\`\`\`mermaid\n${text}\n\`\`\`\n`;
        await bridge.writeFile(path, md);
      }
    } else {
      await bridge.writeFile(path, text.endsWith("\n") ? text : `${text}\n`);
    }
    filePath = path;
    const tab = tabs[activeTab];
    if (tab) {
      tab.path = path;
      tab.label = tabLabel(path);
    }
    sync.markClean();
    updateTitle();
    renderTabs();
    rememberRecent(path);
  }

  async function saveFlow(): Promise<void> {
    if (filePath) {
      await saveTo(filePath);
    } else {
      await saveAsFlow();
    }
  }

  async function saveAsFlow(): Promise<void> {
    const path = await bridge.saveDialog(`${fileBase()}.mmd`);
    if (path) await saveTo(path);
  }

  async function newDocument(type: DiagramType): Promise<void> {
    const template = templateFor(type) ?? `${type}\n`;
    openDocument("Untitled", null, template);
  }

  function rememberRecent(path: string): void {
    const recents = settings_.recents.filter((p) => p !== path);
    recents.unshift(path);
    settings_.recents = recents.slice(0, 10);
    void saveSettings(settings_);
  }

  // ------------------------------------------------------------ modals

  const modalLayer = $("me-modal-layer");
  const modal = $("me-modal");

  function closeModal(): void {
    modalLayer.classList.remove("open");
    modal.innerHTML = "";
  }

  function showModal(build: (box: HTMLElement) => void): void {
    modal.innerHTML = "";
    build(modal);
    modalLayer.classList.add("open");
  }

  function showErrorModal(title: string, message: string): Promise<void> {
    return new Promise((resolve) => {
      showModal((box) => {
        box.innerHTML = `<h2>${title}</h2><p style="white-space:pre-wrap">${message}</p>
          <div class="modal-buttons"><button id="modal-ok" class="primary">OK</button></div>`;
        document.getElementById("modal-ok")?.addEventListener("click", () => {
          closeModal();
          resolve();
        });
      });
    });
  }

  async function confirmUnsaved(): Promise<"save" | "discard" | "cancel"> {
    return new Promise((resolve) => {
      const cleanup = (): void => {
        window.removeEventListener("keydown", onKey);
      };
      const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape") {
          cleanup();
          closeModal();
          resolve("cancel");
        } else if (ev.key === "Enter") {
          ev.preventDefault();
          cleanup();
          closeModal();
          resolve("discard");
        }
      };
      window.addEventListener("keydown", onKey);
      showModal((box) => {
        box.innerHTML = `<h2>Unsaved changes</h2>
          <p>The diagram has changes that are not saved yet.</p>
          <div class="modal-buttons">
            <button id="modal-cancel">Cancel</button>
            <button id="modal-discard" autofocus>Don't save</button>
            <button id="modal-save" class="primary">Save…</button>
          </div>`;
        document.getElementById("modal-cancel")?.addEventListener("click", () => {
          cleanup();
          closeModal();
          resolve("cancel");
        });
        document.getElementById("modal-discard")?.addEventListener("click", () => {
          cleanup();
          closeModal();
          resolve("discard");
        });
        document.getElementById("modal-save")?.addEventListener("click", () => {
          cleanup();
          closeModal();
          resolve("save");
        });
      });
    });
  }

  // ------------------------------------------------------------ new menu

  $("tb-new").addEventListener("click", () => {
    openMenu($("tb-new"), (box) => {
      const visual = DIAGRAM_TYPES.filter((t) => t.tier === "visual");
      const preview = DIAGRAM_TYPES.filter(
        (t) => t.tier === "preview" && t.template !== null && t.type !== "generic",
      );
      const head1 = document.createElement("div");
      head1.className = "menu-head";
      head1.textContent = "Full visual editing";
      box.appendChild(head1);
      for (const t of visual) menuItem(box, t.label, () => void newDocument(t.type));
      const head2 = document.createElement("div");
      head2.className = "menu-head";
      head2.textContent = "Templates (live preview)";
      box.appendChild(head2);
      for (const t of preview) menuItem(box, t.label, () => void newDocument(t.type));
      if (settings_.recents.length > 0) {
        const head3 = document.createElement("div");
        head3.className = "menu-head";
        head3.textContent = "Recent files";
        box.appendChild(head3);
        for (const p of settings_.recents.slice(0, 6)) {
          menuItem(box, p.split(/[\\/]/).pop() ?? p, () => void openPath(p), p);
        }
      }
    });
  });

  $("tb-open").addEventListener("click", () => void openDialogFlow());
  $("me-tab-new").addEventListener("click", () => ($("tb-new") as HTMLButtonElement).click());

  $("tb-save").addEventListener("click", () => void saveFlow());
  $("tb-saveas").addEventListener("click", () => void saveAsFlow());

  // ------------------------------------------------------------ edit ops

  $("tb-undo").addEventListener("click", () => {
    sync.undo();
    void updateToolbarState();
  });
  $("tb-redo").addEventListener("click", () => {
    sync.redo();
    void updateToolbarState();
  });

  /** Delete the current selection — every selected node when several are
   *  selected (shift+click), as one undo step. */
  const deleteSelection = (): void => {
    const keys = sync.canvas.selectedNodeKeys();
    if (keys.length > 1) {
      sync.canvasOps(keys.map((key) => ({ op: "delete" as const, key })));
      return;
    }
    const sel = sync.canvas.selection;
    if (sel) sync.canvasOp({ op: "delete", key: sel.key });
  };

  $("tb-delete").addEventListener("click", deleteSelection);

  /** Auto layout: one undoable op drops every manual position (official
   *  and comment pins); the view then fits the freshly arranged diagram. */
  const autoLayout = (): void => {
    sync.canvasOp({ op: "clearPins" });
    void sync.renderSettled().then(() => sync.canvas.fitToContent());
  };
  $("tb-layout").addEventListener("click", autoLayout);

  $("tb-connect").addEventListener("click", () => {
    const on = !sync.canvas.connectMode;
    sync.canvas.setConnectMode(on);
    ($("tb-connect") as HTMLButtonElement).classList.toggle("active", on);
    $("st-state").textContent = on ? "Connect: click source, then target (Esc cancels)" : "";
  });

  const CENTER_ADD_TYPES: Record<string, string> = {};
  void CENTER_ADD_TYPES;

  $("tb-addnode").addEventListener("click", () => {
    const kind = sync.doc?.model.kind;
    if (!kind) return;
    openMenu($("tb-addnode"), (box) => {
      if (kind === "flowchart") {
        const head = document.createElement("div");
        head.className = "menu-head";
        head.textContent = "Add node (at view center)";
        box.appendChild(head);
        const shapes: Array<[string, string, string]> = [
          ["square", "Rectangle", "Step"],
          ["round", "Rounded", "Step"],
          ["stadium", "Stadium", "Start / end"],
          ["diamond", "Diamond", "Decision"],
          ["circle", "Circle", "Connector"],
          ["dblcircle", "Double circle", "Stop"],
          ["hexagon", "Hexagon", "Prepare"],
          ["cylinder", "Cylinder", "Database"],
          ["subroutine", "Subroutine", "Subprocess"],
          ["parallelogram", "Parallelogram", "Input"],
          ["parallelogramAlt", "Parallelogram alt", "Output"],
          ["trapezoid", "Trapezoid", "Manual"],
          ["flag", "Flag", "Tag"],
        ];
        for (const [shape, label, hint] of shapes) {
          menuItem(box, label, () => {
            sync.canvasOp({
              op: "addNode",
              shape: shape as "square",
              label: hint,
              pt: sync.canvas.centerPt(),
            });
          }, hint);
        }
        const head2 = document.createElement("div");
        head2.className = "menu-head";
        head2.textContent = "Container";
        box.appendChild(head2);
        menuItem(box, "Add subgraph", () => sync.canvasOp({ op: "addGroup", label: "Group" }));
        menuItem(box, "Styles and classes…", () => sync.showStyles());
      } else if (kind === "sequence") {
        menuItem(box, "Add participant", () => sync.canvasOp({ op: "addParticipant", label: "Participant" }));
        menuItem(box, "Add actor", () => sync.canvasOp({ op: "addParticipant", label: "Actor", actor: true }));
        menuItem(box, "Add message (Connect)", () => ($("tb-connect") as HTMLButtonElement).click());
        menuItem(box, "Toggle autonumber", () => {
          const m = sync.doc?.model;
          if (m?.kind === "sequence") {
            sync.canvasOp({ op: "setAutonumber", on: !m.autonumber });
          }
        });
      } else if (kind === "class") {
        menuItem(box, "Add class", () => sync.canvasOp({ op: "addClass", label: "Class" }));
        menuItem(box, "Add relation (Connect)", () => ($("tb-connect") as HTMLButtonElement).click());
        menuItem(box, "Styles and classes…", () => sync.showStyles());
      } else if (kind === "state") {
        menuItem(box, "Add state", () => sync.canvasOp({ op: "addState", label: "state" }));
        menuItem(box, "Add transition (Connect)", () => ($("tb-connect") as HTMLButtonElement).click());
        menuItem(box, "Styles and classes…", () => sync.showStyles());
      } else if (kind === "er") {
        menuItem(box, "Add entity", () => sync.canvasOp({ op: "addClass", label: "ENTITY" }));
        menuItem(box, "Add relationship (Connect)", () => ($("tb-connect") as HTMLButtonElement).click());
      } else if (kind === "mindmap") {
        const sel = sync.canvas.selection;
        const parent = sel?.kind === "node" ? sel.key : null;
        menuItem(box, parent ? "Add child to selection" : "Add child to root", () => {
          sync.canvasOp({ op: "addChild", parent, text: "New idea" });
        });
      } else if (kind === "pie") {
        menuItem(box, "Add slice", () => sync.canvasOp({ op: "addSlice", label: "Slice", value: 10 }));
      } else if (kind === "quadrant") {
        menuItem(box, "Add point", () => sync.canvasOp({ op: "addPoint", label: "Point" }), "chart centre");
        menuItem(box, "Labels and axes…", () => sync.showStyles());
      } else if (kind === "timeline") {
        menuItem(box, "Add period", () => sync.canvasOp({ op: "addPeriod", label: "Period", event: "Event" }));
        menuItem(box, "Add event to the last period", () => {
          const m = sync.doc?.model;
          const periods =
            m?.kind === "timeline"
              ? m.items.flatMap((i) => (i.kind === "section" ? i.periods : i.kind === "period" ? [i] : []))
              : [];
          const last = periods[periods.length - 1];
          sync.canvasOp(
            last
              ? { op: "addEvent", period: last.key, text: "Event" }
              : { op: "addPeriod", label: "Period", event: "Event" },
          );
        });
        menuItem(box, "Add section", () => sync.canvasOp({ op: "addSection", name: "Section" }));
        menuItem(box, "Add title", () => sync.canvasOp({ op: "rename", key: "title", label: "Timeline" }));
      } else if (kind === "gantt") {
        menuItem(box, "Add task", () => sync.canvasOp({ op: "addTask", label: "Task" }));
        menuItem(box, "Add section", () => sync.canvasOp({ op: "addSection", name: "Section" }));
        menuItem(box, "Add title", () => sync.canvasOp({ op: "rename", key: "title", label: "Plan" }));
      } else if (kind === "block") {
        menuItem(box, "Add block", () => sync.canvasOp({ op: "addBlock", label: "Block" }));
        menuItem(box, "Add link (Connect)", () => ($("tb-connect") as HTMLButtonElement).click());
        menuItem(box, "Add composite block", () => sync.canvasOp({ op: "addComposite" }));
        menuItem(box, "Add space block", () => sync.canvasOp({ op: "addSpace" }));
      } else {
        const head = document.createElement("div");
        head.className = "menu-head";
        head.textContent = "This diagram type edits in the text pane";
        box.appendChild(head);
      }
    });
  });

  // ------------------------------------------------------------ menu bar

  // Native application menu via the established Tauri menu API; rebuilt on
  // every state change so checkmarks/enabled flags stay fresh.

  const item = (
    label: string,
    action?: () => void,
    enabled = true,
  ): MenuItemSpec => ({ kind: "item", label, enabled, action });
  const check = (
    label: string,
    checked: boolean,
    action?: () => void,
    enabled = true,
  ): MenuItemSpec => ({ kind: "check", label, checked, enabled, action });
  const sep = (): MenuItemSpec => ({ kind: "sep" });
  const sub = (label: string, children: MenuItemSpec[], enabled = true): MenuItemSpec => ({
    kind: "sub",
    label,
    enabled,
    children,
  });

  const newSubmenu = (): MenuItemSpec[] => [
    ...DIAGRAM_TYPES.filter((t) => t.tier === "visual").map((t) =>
      item(t.label, () => void newDocument(t.type)),
    ),
    sep(),
    ...DIAGRAM_TYPES.filter(
      (t) => t.tier === "preview" && t.template !== null && t.type !== "generic",
    ).map((t) => item(t.label, () => void newDocument(t.type))),
  ];

  // Node shapes under their mermaid v13 names (engine/shapes.ts is the one
  // table the palette, the menu and the properties panel read).
  const FC_SHAPE_ITEMS: MenuItemSpec[] = FC_SHAPE_INFO.filter((s) => s.shape !== "text").map((s) =>
    item(s.classic ? `${s.name} (${s.classic})` : s.name, () =>
      sync.canvasOp({ op: "addNode", shape: s.shape, label: s.hint, pt: sync.canvas.centerPt() }),
    ),
  );
  const FC_NAMED_ITEMS: MenuItemSpec[] = PALETTE_NAMED_SHORTS.map((short) => {
    const info = NAMED_SHAPES.find((n) => n.short === short);
    return item(info ? `${info.name} (${info.semantic})` : short, () =>
      sync.canvasOp({
        op: "addNode",
        shape: namedShape(short),
        label: info?.semantic ?? short,
        pt: sync.canvas.centerPt(),
      }),
    );
  });

  function diagramMenu(): MenuItemSpec[] {
    const kind = sync.doc?.model.kind;
    let base: MenuItemSpec[];
    switch (kind) {
      case "flowchart":
        base = [
          sub("Add node", FC_SHAPE_ITEMS),
          sub("Add named shape", FC_NAMED_ITEMS),
          item("Add subgraph", () => sync.canvasOp({ op: "addGroup", label: "Group" })),
          sep(),
          check("Connect mode", sync.canvas.connectMode, () =>
            ($("tb-connect") as HTMLButtonElement).click(),
          ),
          item("Styles and classes…", () => sync.showStyles()),
        ];
        break;
      case "sequence":
        base = [
          item("Add participant", () => sync.canvasOp({ op: "addParticipant", label: "Participant" })),
          item("Add actor", () => sync.canvasOp({ op: "addParticipant", label: "Actor", actor: true })),
          check("Connect mode", sync.canvas.connectMode, () =>
            ($("tb-connect") as HTMLButtonElement).click(),
          ),
          check(
            "Autonumber",
            sync.doc?.model.kind === "sequence" ? sync.doc.model.autonumber : false,
            () => {
              const m = sync.doc?.model;
              if (m?.kind === "sequence")
                sync.canvasOp({ op: "setAutonumber", on: !m.autonumber });
            },
          ),
        ];
        break;
      case "class":
        base = [
          item("Add class", () => sync.canvasOp({ op: "addClass", label: "Class" })),
          check("Connect mode", sync.canvas.connectMode, () =>
            ($("tb-connect") as HTMLButtonElement).click(),
          ),
          item("Styles and classes…", () => sync.showStyles()),
        ];
        break;
      case "state":
        base = [
          item("Add state", () => sync.canvasOp({ op: "addState", label: "state" })),
          check("Connect mode", sync.canvas.connectMode, () =>
            ($("tb-connect") as HTMLButtonElement).click(),
          ),
          item("Styles and classes…", () => sync.showStyles()),
        ];
        break;
      case "er":
        base = [
          item("Add entity", () => sync.canvasOp({ op: "addClass", label: "ENTITY" })),
          check("Connect mode", sync.canvas.connectMode, () =>
            ($("tb-connect") as HTMLButtonElement).click(),
          ),
        ];
        break;
      case "mindmap":
        base = [
          item("Add child node", () => {
            const sel = sync.canvas.selection;
            sync.canvasOp({
              op: "addChild",
              parent: sel?.kind === "node" ? sel.key : null,
              text: "New idea",
            });
          }),
        ];
        break;
      case "pie":
        base = [item("Add slice", () => sync.canvasOp({ op: "addSlice", label: "Slice", value: 10 }))];
        break;
      case "quadrant":
        base = [
          item("Add point", () => sync.canvasOp({ op: "addPoint", label: "Point" })),
          // the chart's own text: title, both axes, the four quadrant labels
          item("Labels and axes…", () => sync.showStyles()),
        ];
        break;
      case "timeline":
        base = [
          item("Add period", () => sync.canvasOp({ op: "addPeriod", label: "Period", event: "Event" })),
          item("Add section", () => sync.canvasOp({ op: "addSection", name: "Section" })),
          item("Add title", () => sync.canvasOp({ op: "rename", key: "title", label: "Timeline" })),
        ];
        break;
      case "gantt":
        base = [
          item("Add task", () => sync.canvasOp({ op: "addTask", label: "Task" })),
          item("Add section", () => sync.canvasOp({ op: "addSection", name: "Section" })),
          item("Add title", () => sync.canvasOp({ op: "rename", key: "title", label: "Plan" })),
        ];
        break;
      case "block":
        base = [
          item("Add block", () => sync.canvasOp({ op: "addBlock", label: "Block" })),
          item("Add composite block", () => sync.canvasOp({ op: "addComposite" })),
          item("Add space block", () => sync.canvasOp({ op: "addSpace" })),
        ];
        break;
      default:
        base = [item("This diagram family edits in the text pane", undefined, false)];
        break;
    }
    // Layout tools for every family whose elements can be dragged (sequence
    // participants move horizontally only, so vertical tools are omitted).
    const horizontalOnly = kind === "sequence";
    if (kind === "flowchart" || kind === "class" || kind === "state" || kind === "er" || kind === "mindmap" || horizontalOnly) {
      const c = sync.canvas;
      const align = (mode: Parameters<typeof c.alignSelection>[0]) => item(
        { left: "Left", hcenter: "Center horizontally", right: "Right", top: "Top", middle: "Center vertically", bottom: "Bottom" }[mode],
        () => c.alignSelection(mode),
      );
      const vertical = !horizontalOnly;
      base.push(
        sep(),
        sub("Align", [
          align("left"),
          align("hcenter"),
          align("right"),
          ...(vertical ? [align("top"), align("middle"), align("bottom")] : []),
        ]),
        sub("Distribute", [
          item("Horizontally", () => c.distributeSelection("h")),
          ...(vertical ? [item("Vertically", () => c.distributeSelection("v"))] : []),
        ]),
        sep(),
        item("Auto layout", autoLayout),
      );
    }
    return base;
  }

  async function toggleSnap(): Promise<void> {
    sync.canvas.gridSnap = !sync.canvas.gridSnap;
    settings_.snap = sync.canvas.gridSnap;
    void saveSettings(settings_);
    await rebuildNativeMenu();
  }

  /** Collapse/expand the element palette (View menu); the canvas refits. */
  async function togglePalette(): Promise<void> {
    settings_.panels.palette = settings_.panels.palette === false;
    applyPanelVisibility(settings_.panels);
    void saveSettings(settings_);
    await rebuildNativeMenu();
    window.setTimeout(() => sync.canvas.fitToContent(), 60);
  }

  async function rebuildNativeMenu(): Promise<void> {
    await bridge.setApplicationMenu([
      {
        label: "File",
        items: [
          sub("New", newSubmenu()),
          item("Open…", () => void openDialogFlow()),
          sub(
            "Open Recent",
            settings_.recents.slice(0, 8).map((p) =>
              item(p.split(/[\\/]/).pop() ?? p, () => void openPath(p)),
            ),
            settings_.recents.length > 0,
          ),
          sep(),
          item("Save", () => void saveFlow()),
          item("Save As…", () => void saveAsFlow()),
          item("Close tab", () => void closeTab(activeTab)),
          sep(),
          sub("Export", [
            item("Copy Mermaid text", () => {
              sync.textPane.flush();
              void bridge.copyToClipboard(sync.currentText());
            }),
            item("Copy rendered SVG", () => {
              const svg = svgText();
              if (svg) void bridge.copyToClipboard(svg);
            }),
            item("Save SVG…", () => void saveSvgFlow()),
            item("Save PNG…", () => void savePngFlow()),
          ]),
          sep(),
          item("Exit", () => void bridge.requestClose()),
        ],
      },
      {
        label: "Edit",
        items: [
          item("Undo", () => {
            sync.undo();
            void updateToolbarState();
          }, sync.canUndo()),
          item("Redo", () => {
            sync.redo();
            void updateToolbarState();
          }, sync.canRedo()),
          sep(),
          item(
            "Delete selection",
            () => {
              const sel = sync.canvas.selection;
              if (sel) sync.canvasOp({ op: "delete", key: sel.key });
            },
            sync.canvas.selection !== null,
          ),
          sep(),
          check("Connect mode", sync.canvas.connectMode, () =>
            ($("tb-connect") as HTMLButtonElement).click(),
          ),
        ],
      },
      {
        label: "View",
        items: [
          check("Text panel", settings_.panels.text, () =>
            ($("tb-p-text") as HTMLButtonElement).click(),
          ),
          check("Visual panel", settings_.panels.visual, () =>
            ($("tb-p-visual") as HTMLButtonElement).click(),
          ),
          check("Rendering panel", settings_.panels.output, () =>
            ($("tb-p-output") as HTMLButtonElement).click(),
          ),
          check("Element palette", settings_.panels.palette !== false, () => void togglePalette()),
          sep(),
          item("Zoom In", () => sync.canvas.zoomBy(1.2)),
          item("Zoom Out", () => sync.canvas.zoomBy(1 / 1.2)),
          item("Fit Diagram", () => sync.canvas.fitToContent()),
          sep(),
          sub("Theme", [
            check("System", settings_.skin === "system", () => void applySkinChoice("system")),
            check("Light", settings_.skin === "light", () => void applySkinChoice("light")),
            check("Dark", settings_.skin === "dark", () => void applySkinChoice("dark")),
          ]),
          sep(),
          check("Snap to grid", sync.canvas.gridSnap, () => void toggleSnap()),
        ],
      },
      { label: "Diagram", items: diagramMenu() },
      {
        label: "Help",
        items: [
          item("About MermaidEditor", () => {
            showModal((box) => {
              box.innerHTML = `<h2>MermaidEditor</h2>
                <p>An offline see-what-you-get editor for Mermaid diagrams.<br/>
                Mermaid 13 · Tauri 2 · MIT license.</p>
                <p style="color:var(--me-muted)">The runtime has no network capability.
                The visual editor generates Mermaid; the text stays editable;
                all panels stay in sync.</p>
                <pre id="modal-credits" style="max-height:40vh; overflow:auto;
                  font-size:12px; line-height:1.5; white-space:pre-wrap;
                  background:var(--me-bg, rgba(127,127,127,0.08));
                  padding:8px 10px; border-radius:6px;"></pre>
                <div class="modal-buttons"><button id="modal-ok" class="primary">OK</button></div>`;
              document
                .getElementById("modal-ok")
                ?.addEventListener("click", closeModal);
              // The third-party credits come from the shell (the build-time
              // generated file); load them into the scrollable block.
              void bridge
                .readCredits()
                .then((credits) => {
                  const pre = document.getElementById("modal-credits");
                  if (pre) pre.textContent = credits;
                })
                .catch(() => {
                  const pre = document.getElementById("modal-credits");
                  if (pre)
                    pre.textContent =
                      "Third-party credits could not be loaded.";
                });
            });
          }),
        ],
      },
    ]);
  }

  async function applySkinChoice(skin: Skin): Promise<void> {
    settings_.skin = skin;
    applySkin(skin);
    void saveSettings(settings_);
    ensureMermaid();
    sync.outputPane.invalidate();
    const text = sync.currentText();
    if (sync.doc) void sync.canvas.render(text, sync.doc, { fit: false });
    await rebuildNativeMenu();
  }

  // ------------------------------------------------------------ palette

  const paletteHandlers = {
    family: (): string | null => {
      const doc = sync.doc;
      return doc && doc.tier === "visual" ? doc.model.kind : null;
    },
    onDropElement: (ops: Parameters<Sync["canvasOps"]>[0]): void => {
      sync.canvasOps(ops);
      // what was just added must not land outside the view
      void sync.renderSettled().then(() => sync.canvas.revealAdded());
    },
    svgPointFromClient: (x: number, y: number) =>
      sync.canvas.svgPointFromClient(x, y),
    chartPointFromSvg: (pt: Pt) => sync.canvas.chartPointFromSvg(pt),
  };
  const palette = new Palette("me-palette", paletteHandlers);
  installCanvasDrop($("me-canvas-scroll"), paletteHandlers, () => sync.doc);

  // ------------------------------------------------------------ panels

  const paneTargets: Record<string, string> = {
    "tb-p-text": "me-text-pane",
    "tb-p-visual": "me-canvas-pane",
    "tb-p-output": "me-output-pane",
  };

  function applyPanelVisibility(panels: AppSettings["panels"]): void {
    for (const [btnId, paneId] of Object.entries(paneTargets)) {
      const on = panels[
        btnId === "tb-p-text" ? "text" : btnId === "tb-p-visual" ? "visual" : "output"
      ];
      const btn = $(btnId);
      const pane = $(paneId);
      btn.classList.toggle("active", on);
      (pane as HTMLElement).hidden = !on;
      (pane as HTMLElement).style.display = on ? "" : "none";
    }
    // Panel order: text | visual | rendering. The properties panel is a
    // subelement of the visual pane and hides with it automatically.
    $("me-split-a").hidden = !(panels.text && panels.visual);
    $("me-split-b").hidden = !(panels.visual && panels.output);
    // The element palette collapses to give the canvas its width back.
    const paletteOff = panels.palette === false;
    $("me-palette").hidden = paletteOff;
    $("me-palette").style.display = paletteOff ? "none" : "";
    $("tb-p-palette").classList.toggle("active", !paletteOff);
  }

  $("tb-p-palette").addEventListener("click", () => void togglePalette());

  for (const btnId of Object.keys(paneTargets)) {
    $(btnId).addEventListener("click", () => {
      const key = btnId === "tb-p-text" ? "text" : btnId === "tb-p-visual" ? "visual" : "output";
      settings_.panels[key] = !settings_.panels[key];
      applyPanelVisibility(settings_.panels);
      void saveSettings(settings_);
      window.setTimeout(() => sync.canvas.fitToContent(), 60);
    });
  }

  // ------------------------------------------------------------ splitters

  function wireSplitter(id: string, leftPaneId: string): void {
    const el = $(id);
    let dragging = false;
    el.addEventListener("pointerdown", (ev) => {
      dragging = true;
      el.setPointerCapture(ev.pointerId);
    });
    el.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const pane = $(leftPaneId);
      const split = $("me-split");
      const rect = split.getBoundingClientRect();
      const width = Math.max(180, Math.min(ev.clientX - rect.left - 8, rect.width - 240));
      pane.style.flex = `0 0 ${width}px`;
    });
    el.addEventListener("pointerup", () => {
      dragging = false;
      settings_.paneWidths = {
        ...settings_.paneWidths,
        [leftPaneId === "me-text-pane" ? "text" : "canvas"]: Math.round(
          $(leftPaneId).getBoundingClientRect().width,
        ),
      };
      void saveSettings(settings_);
    });
  }
  wireSplitter("me-split-a", "me-text-pane");
  wireSplitter("me-split-b", "me-canvas-pane");

  /** Restore the splitter widths the user last dragged to (the panes are
   *  flex items; a narrow window falls back to the default widths). */
  function applyPaneWidths(): void {
    if (window.innerWidth < 1000) return;
    const widths = settings_.paneWidths ?? {};
    if (widths.text && widths.text >= 180) {
      $("me-text-pane").style.flex = `0 0 ${Math.min(widths.text, window.innerWidth / 2)}px`;
    }
    if (widths.canvas && widths.canvas >= 180) {
      $("me-canvas-pane").style.flex = `0 0 ${Math.min(widths.canvas, window.innerWidth / 2)}px`;
    }
  }

  // ------------------------------------------------------------ zoom

  const zoomLabel = $("tb-zoom");
  sync.canvas.setOnZoom((z) => {
    zoomLabel.textContent = `${Math.round(z * 100)}%`;
  });
  $("tb-zoomin").addEventListener("click", () => sync.canvas.zoomBy(1.2));
  $("tb-zoomout").addEventListener("click", () => sync.canvas.zoomBy(1 / 1.2));
  $("tb-fit").addEventListener("click", () => sync.canvas.fitToContent());

  // ------------------------------------------------------------ theme

  $("tb-theme").addEventListener("click", () => {
    openMenu($("tb-theme"), (box) => {
      const head = document.createElement("div");
      head.className = "menu-head";
      head.textContent = "Skin";
      box.appendChild(head);
      for (const skin of ["system", "light", "dark"] as Skin[]) {
        menuItem(box, skin === settings_.skin ? `${skin} ✓` : skin, () => {
          settings_.skin = skin;
          applySkin(skin);
          void saveSettings(settings_);
          // Re-render both mermaid surfaces with the new theme.
          ensureMermaid();
          sync.outputPane.invalidate();
          const text = sync.currentText();
          if (sync.doc) void sync.canvas.render(text, sync.doc, { fit: false });
        });
      }
      const note = document.createElement("div");
      note.className = "menu-head";
      note.textContent = "Mermaid theme follows the skin";
      box.appendChild(note);
    });
  });

  // ------------------------------------------------------------ export

  function svgText(): string {
    const svg = document.querySelector("#me-output svg, #me-canvas svg");
    if (!svg) return "";
    const clone = svg.cloneNode(true) as SVGElement;
    // Keep the root style: mermaid 13 theme variables live there, so the
    // exported SVG keeps its colors. Only cap runaway max-width.
    clone.style.maxWidth = "none";
    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
  }

  $("tb-copy").addEventListener("click", () => {
    openMenu($("tb-copy"), (box) => {
      menuItem(box, "Copy Mermaid text", () => {
        sync.textPane.flush();
        void bridge.copyToClipboard(sync.currentText());
      });
      menuItem(box, "Copy rendered SVG", () => {
        const svg = svgText();
        if (svg) void bridge.copyToClipboard(svg);
      });
      menuItem(box, "Save SVG…", () => void saveSvgFlow());
      menuItem(box, "Save PNG…", () => void savePngFlow());
    });
  });

  async function saveSvgFlow(): Promise<void> {
    const svg = svgText();
    if (!svg) return;
    const path = await bridge.saveDialog(`${fileBase()}.svg`);
    if (path) await bridge.writeFile(path, svg);
  }

  async function savePngFlow(): Promise<void> {
    const svg = svgText();
    if (!svg) return;
    const path = await bridge.saveDialog(`${fileBase()}.png`);
    if (!path) return;
    const dataUrl = await rasterizeSvg(svg);
    if (dataUrl) {
      const base64 = dataUrl.split(",")[1] ?? "";
      // Binary write through the shell (base64 crate decodes Rust-side) —
      // never write the base64 text itself.
      await bridge.writeBinaryFile(path, base64);
    }
  }

  function rasterizeSvg(svg: string): Promise<string | null> {
    return new Promise((resolve) => {
      const blob = new Blob([svg], { type: "image/svg+xml" });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const scale = 2;
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, img.width * scale);
        canvas.height = Math.max(1, img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.fillStyle = effectiveDark() ? "#0d1117" : "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL("image/png"));
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  // ------------------------------------------------------------ keyboard

  window.addEventListener("keydown", (ev) => {
    const target = ev.target as HTMLElement;
    const inText =
      !!target?.closest("#me-text") || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === "s") {
      ev.preventDefault();
      if (ev.shiftKey) void saveAsFlow();
      else void saveFlow();
      return;
    }
    if (mod && ev.key.toLowerCase() === "o") {
      ev.preventDefault();
      void openDialogFlow();
      return;
    }
    if (mod && ev.key.toLowerCase() === "w") {
      ev.preventDefault();
      void closeTab(activeTab);
      return;
    }
    // Undo/redo always go through the app history — it interleaves text
    // edits (coalesced per typing burst) with visual ops; the textarea's
    // own undo would be reset by every visual edit anyway.
    if (mod && ev.key.toLowerCase() === "z" && !ev.shiftKey) {
      ev.preventDefault();
      sync.undo();
      void updateToolbarState();
      return;
    }
    if ((mod && ev.key.toLowerCase() === "y") || (mod && ev.shiftKey && ev.key.toLowerCase() === "z")) {
      ev.preventDefault();
      sync.redo();
      void updateToolbarState();
      return;
    }
    if (mod && ev.key.toLowerCase() === "a" && !inText) {
      ev.preventDefault();
      sync.canvas.selectAll();
      return;
    }
    if (ev.key === "Delete" && !inText) {
      const sel = sync.canvas.selection;
      if (sel) {
        ev.preventDefault();
        deleteSelection();
      }
      return;
    }
    if (ev.key === "F2" && !inText) {
      const sel = sync.canvas.selection;
      if (sel?.kind === "node") {
        ev.preventDefault();
        sync.canvas.beginInlineEdit(sel.key, sel.key);
      }
      return;
    }
    if (mod && ev.key === "0" && !inText) {
      // The Fit button's documented shortcut.
      ev.preventDefault();
      sync.canvas.fitToContent();
      return;
    }
    if (ev.key === "Escape") {
      sync.canvas.setConnectMode(false);
      ($("tb-connect") as HTMLButtonElement).classList.remove("active");
      closeMenus();
      closeModal();
    }
  });

  // ------------------------------------------------------------ dnd + close

  bridge.watchDragDrop({
    onEnter: () => document.body.dataset.drop = "true",
    onLeave: () => delete document.body.dataset.drop,
    onDrop: (paths) => {
      delete document.body.dataset.drop;
      const path = paths[0];
      if (path) void openPath(path);
    },
  });

  // The shell blocks the close request while the document is dirty and
  // asks this page to resolve it. After save/discard the shell flag is
  // cleared and the window closes through request_close.
  let confirmingClose = false;
  await bridge.onConfirmClose(() => {
    void (async () => {
      if (confirmingClose) return;
      confirmingClose = true;
      try {
        // every tab with unsaved changes resolves before the window closes
        for (;;) {
          sync.textPane.flush();
          let next = -1;
          for (let i = 0; i < tabs.length; i++) {
            const dirty = i === activeTab ? sync.dirty : (tabs[i]?.state?.dirty ?? false);
            if (dirty) {
              next = i;
              break;
            }
          }
          if (next < 0) break;
          if (next !== activeTab) switchTab(next);
          const choice = await confirmUnsaved();
          if (choice === "cancel") return;
          if (choice === "save") {
            await saveFlow();
            if (sync.dirty) return; // Save As was cancelled
          } else {
            sync.markClean();
          }
        }
        await bridge.requestClose();
      } finally {
        confirmingClose = false;
      }
    })();
  });

  // ------------------------------------------------------------ boot

  applySkin(settings_.skin);
  applyPanelVisibility(settings_.panels);
  applyPaneWidths();
  sync.canvas.gridSnap = settings_.snap === true;
  // the toolbar's icon placeholders (lucide, bundled offline)
  installChromeIcons();
  ensureMermaid();
  // Boot with a starter flowchart (clean state) so the canvas is alive from
  // the first frame - the same behavior mermaid.live has. It is the first
  // tab; opening a file fills it (it is pristine) or adds another.
  tabs.push({ label: "Untitled", path: null, state: null });
  activeTab = 0;
  renderTabs();
  sync.loadText(templateFor("flowchart") ?? "flowchart TD");
  sync.markClean();
  window.setTimeout(() => sync.canvas.fitToContent(), 300);
  // The text pane starts focused (like mermaid.live's editor): typing works
  // immediately without a prior click.
  sync.textPane.focus();
  updateTitle();
  void updateToolbarState();
  $("st-state").textContent = "Ready — use New or Open";

  // A file named on the command line (or double-clicked in Explorer once
  // the owner registered the file association) opens at boot; a second
  // launch hands its file to this window. Every path goes through one
  // `take`: at the end of boot, when the shell signals a hand-over, and
  // whenever the window gains focus - so a hand-over that arrives while
  // the page is still booting is never lost, and never opened twice.
  const takeLaunchFile = async (): Promise<void> => {
    const path = await bridge.takeLaunchFile();
    if (path) await openPath(path);
  };
  void takeLaunchFile();
  void bridge.onOpenPath(() => void takeLaunchFile());
  window.addEventListener("focus", () => void takeLaunchFile());
}
