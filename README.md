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
- **Drag** flowchart nodes freely — the node follows the pointer live and
  **connected arrows follow the drag** (endpoints re-anchor, edge labels
  ride along; self-loops and parallel edges included). Positions persist as
  **official mermaid v13 pin syntax** (`A@{ x: 40, y: 120 }`), so the file
  stays portable.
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
credits) · `tsc --noEmit` · ESLint · the headless engine test suite (188
tests: parse/serialize round-trips for every diagram family, visual ops,
path surgery incl. self-loop congruence, plus a **render smoke test that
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
node tools/ui-run.mjs dragtest   # drag with arrow-follow (30 checks)
node tools/ui-run.mjs renderall  # all 38 fixture diagrams render error-free
```

Individual commands: `npm test` (engine), `npm run lint`, `npm run
typecheck`, `cargo test` (in `src-tauri/`).

## Project layout

| Path | What it is |
|---|---|
| `src-tauri/` | The Tauri shell: window, lifecycle, native dialogs, file IO, settings, clipboard — the only crate that talks to Tauri. |
| `frontend/engine/` | The pure-TypeScript editing brain: document model, per-family parsers and serializers, visual ops, path surgery, layout-pin codec, AST-id mapping, markdown-fence handling. No DOM, no Tauri — fully unit-tested. |
| `frontend/editor/` | The DOM layer: canvas (mermaid render + interaction overlay + pins), text pane (highlighting, gutter), output pane, properties panel, sync controller, app shell. |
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
mermaid tool would show. Manual layout uses mermaid v13's official node-pin
syntax, applied post-render with edge-path surgery (endpoint + control-point
shift); a pin-aware layout plugin is the v0.2 roadmap item. Click-to-source
mapping rides mermaid 13's `data-ast` attributes.

## Status

v0.1.2 - the project is 0.x software. Manual-layout edge re-anchoring now
follows dragged nodes (anchors only; routes keep mermaid's shape). Group-relative
pins, subgraph borders following members, drag for non-flowchart families, and a
pin-aware layout plugin are on the roadmap.

## License

MIT — see [LICENSE](LICENSE).
