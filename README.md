# MermaidEditor

An **offline, see-what-you-get desktop editor for Mermaid diagrams** on
Windows/Linux/macOS, built with **Tauri 2**: a small Rust shell hosting the
operating system's own web view. The runtime declares **no network
capability** — nothing is fetched, ever. All assets (mermaid 13) are bundled
at build time.

## What it is

Three panels, each toggleable, kept in sync both ways:

| Panel | What it is |
|---|---|
| **Visual editor** | The interactive canvas. Select, move, connect, rename and delete diagram elements; the Mermaid text is generated for you. |
| **Rendered output** | The pristine mermaid render of the current text — exactly what mermaid itself draws, without editor overlays. |
| **Text** | The Mermaid source with syntax highlighting, error marks and a line gutter. |

Whichever panel you drive updates the others. Text edits re-parse and
re-render (debounced); visual edits regenerate the text in place. Selecting
an element on the canvas highlights its source line in the text.

### Visual editing (tier "visual")

Flowchart, sequence, class, state, ER, mindmap and pie diagrams have a
structured model behind the canvas:

- **Add** nodes/elements from a palette (shapes for flowcharts, participants
  for sequence, entities for ER, …)
- **Connect** tool: click source, then target — creates edges, messages,
  relations or transitions per diagram family
- **Drag** elements freely in every visual family — flowchart and
  subgraph members, class/state/ER entities, mindmap nodes, sequence
  participants (horizontal). The element follows the pointer live and
  **connected arrows follow the drag**: edges to moved elements are
  re-routed (border anchors, mermaid-style curves, lane offsets for
  parallel edges), arrowheads and cardinality markers rotate with their
  anchor, edge labels ride along, sequence lifelines take their messages
  and notes with them. Positions persist in the file — flowchart as
  **official mermaid v13 pin syntax** (`A@{ x: 40, y: 120 }`), every other
  family as plain mermaid comment lines (`%% me-pin Dog@{ x: 300, y: 40 }`)
  that mermaid ignores and other tools just see as comments.
- **Subgraphs** grow around dragged members and travel when all their
  members move; dragging a subgraph moves all its members (one undo step).
- **Auto layout** (toolbar button and Diagram menu) drops every manual
  position in one undoable step and lets mermaid arrange the diagram again.
- **Multi-selection** (shift+click, Ctrl+A) with **align / distribute**
  (Diagram menu), **snap to grid** (View menu) and a **unified undo**:
  typing and visual edits interleave on one history, Ctrl+Z / Ctrl+Y
  everywhere.
- **Rename** by double-click; **delete** with the Del key (deleting a node
  removes its edges)
- A properties panel edits labels, shapes, arrowheads, cardinalities,
  members/attributes
- **Help → About** shows the app info, the bundled engine versions and
  every third-party dependency with its license (MIT for the editor
  itself)

### Everything else (tier "preview")

All remaining mermaid 13 diagram families — agentflow, C4, architecture,
block, kanban, timeline, gantt, gitGraph, quadrant, journey, radar, sankey,
xychart, treemap, packet, requirement, zenuml, usecase, cynefin and
anything unrecognized — render live from the text and stay editable there.
The New-diagram menu ships a render-tested template for each.

### Files

`.mmd` / `.mermaid` / `.txt` are edited as-is; in `.md` files the editor
edits the **first ` ```mermaid ` fenced block** and preserves everything
around it. Open (Ctrl+O), Save (Ctrl+S), Save As (Ctrl+Shift+S), drag-and-drop,
recent files, an unsaved-changes guard and dark/light/system skins are
built in. Export copies Mermaid text or SVG and saves SVG/PNG.

### Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | Open / Save / Save As |
| Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) | Undo / Redo — one history for typing and visual edits, in every pane |
| Ctrl+A | Select every element on the canvas |
| Shift+click | Add / remove an element from the selection |
| Delete | Delete the selection (every selected element; cascades edges) |
| F2 | Rename the selected element inline (double-click works too) |
| Ctrl+0 | Fit the diagram to the view |
| Esc | Cancel connect mode, close menus and dialogs |
| Mouse wheel / drag on empty canvas | Zoom / pan |

## Build

Prerequisites: Node.js 20+ with npm; Rust stable (rustup default profile);
WebView2 Evergreen (preinstalled on Windows 10/11).

```bash
npm install        # once, with network
npm run build      # regenerates the About credits + bundles the frontend into dist/
cargo build --release   # produces the self-contained binary
```

The executable is one file (`src-tauri/target/release/MermaidEditor.exe` on
Windows): the frontend tree is compiled into it. `npm run build` must run
before any cargo command (a fresh checkout compiles against the committed
`dist/` placeholder).

## Test

```bash
npm run gate       # the verification gate (see below)
```

The gate runs, in order: frontend build (which also regenerates the About
credits) · `tsc --noEmit` · ESLint · the headless engine test suite (202
tests: parse/serialize round-trips for every diagram family, visual ops,
path surgery incl. self-loop congruence, edge routing math, comment-pin
round-trips, plus a **render smoke test that
renders every New-diagram template through mermaid 13 in Node**) · `cargo
fmt --check` · `cargo clippy -D warnings` · **`cargo deny check licenses
bans sources`** (the `deny.toml` policy) · `cargo build --release` ·
`cargo test` · the **About-credits freshness check** (regenerates
`src-tauri/credits.txt` in memory and compares). It exits non-zero unless
every step exits 0. Full output lands in `gate-logs/`.

Real-pointer UI tests run against the built executable (CDP-driven; they
wipe the WebView cache and launch the app themselves):

```bash
node tools/ui-run.mjs phase1     # boot, palette add/drag, panels, rename, delete
node tools/ui-run.mjs phase3     # connect + delete on flowchart/sequence/class
node tools/ui-run.mjs deltest    # cascade deletions
node tools/ui-run.mjs dragtest   # flowchart drag with arrow-follow (30 checks)
node tools/ui-run.mjs dragtest2  # class/state/ER/mindmap/sequence drags, subgraphs
node tools/ui-run.mjs edittest   # unified undo, multi-select, align/distribute, snap, auto layout
node tools/ui-run.mjs renderall  # all 38 fixture diagrams render error-free
```

Individual commands: `npm test` (engine), `npm run lint`, `npm run
typecheck`, `cargo test` (in `src-tauri/`).

## Project layout

| Path | What it is |
|---|---|
| `src-tauri/` | The Tauri shell: window, lifecycle, native dialogs, file IO, settings, clipboard — the only crate that talks to Tauri. |
| `frontend/engine/` | The pure-TypeScript editing brain: document model, per-family parsers and serializers, visual ops, path surgery, edge routing (`routing.ts`), layout pins (official and comment-carried), AST-id mapping, markdown-fence handling. No DOM, no Tauri — fully unit-tested. |
| `frontend/editor/` | The DOM layer: canvas (mermaid render, pin wraps, edge routing via `edges.ts`, selection/drag, overlay), sequence layout surgery (`seqdom.ts`), text pane (highlighting, gutter), output pane, properties panel, sync controller (history), app shell. |
| `frontend/bridge/` | The only module allowed to import `@tauri-apps/*`. |
| `frontend/contract/` | The IPC wire types (mirror of the shell commands). |
| `tools/` | Frontend bundler, engine bundler, icon generator, About-credits generator, verification-gate driver, CDP UI-test runner/driver. |
| `tests/` | Headless engine tests (Node's test runner). |
| `dist/` | The built static tree the binary embeds (placeholder committed). |

## Architecture in one paragraph

The editor is **model-driven**: text in → tolerant per-family parser →
`MeDoc` (a structured model; unknown constructs are kept verbatim) → visual
ops mutate the model → deterministic serializer → mermaid text → mermaid 13
renders it. "What you see" is mermaid's own rendering, so the promise is
honest: if mermaid accepts the text, you see the same diagram any other
mermaid tool would show. Manual layout is applied post-render: mermaid
v13's official node-pin syntax for flowcharts, plain `%% me-pin` comment
lines for every other visual family (the engine extracts and re-emits
them); moved elements are translated and their edges re-routed between
the actual boxes (`frontend/engine/routing.ts`). Click-to-source mapping
rides mermaid 13's `data-ast` attributes.

## Status

v0.1.4 - the project is 0.x software. Drag works in every visual family
with re-routed edges, following arrowheads and labels, and subgraphs that
follow or travel with their members; an Auto layout button, multi-selection
with align/distribute, grid snap and a unified undo history round off the
editing flow. Open on the roadmap: a pin-aware layout plugin (edge
avoidance and label collision inside mermaid's own layout) and
group-relative pin semantics.

## License

MIT — see [LICENSE](LICENSE).
