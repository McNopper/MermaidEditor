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
| **Text** | The Mermaid source in CodeMirror 6 with mermaid's own language service - live diagnostics, completion and per-type highlighting - plus error marks and a line gutter. |

Whichever panel you drive updates the others. Text edits re-parse and
re-render (debounced); visual edits regenerate the text in place. Selecting
an element on the canvas highlights its source line in the text.

### Visual editing (tier "visual")

Flowchart, sequence, class, state, ER, mindmap, pie, quadrant, timeline,
gantt and block diagrams have a structured model behind the canvas:

- **Add** nodes/elements from a palette (shapes for flowcharts, participants
  and frames — Loop, Alt, Par, Opt, Break, Critical, Rect — for sequence,
  entities for ER, …) — every shape under its **mermaid v13
  name** (Rectangle, Rounded Rectangle, Framed Rectangle, Lean Right …,
  plus all named shapes such as Document, Notched Rectangle or Lightning
  Bolt), one name per line, and every shape chip shows **mermaid's own
  drawing of that shape**; the palette collapses when you need the width.
  Whatever you add is brought into view (a node appears where you drop it;
  an element without a free position, like a sequence participant, lands in
  the layout and the diagram fits to show it)
- **Connect** tool: click source, then target — creates edges, messages,
  relations or transitions per diagram family
- **Drag** elements freely in every visual family - flowchart and
  subgraph members, class/state/ER entities, mindmap nodes, sequence
  participants (horizontal); a block diagram element's drag is a **cell
  move** in its grid (the statement that declares it reorders), never a
  pin. The element follows the pointer live and
  **connected arrows follow the drag**: edges to moved elements are
  re-routed (border anchors, mermaid-style curves, lane offsets for
  parallel edges, **detours around nodes that get in the way** — and back
  again when the way is clear), arrowheads and cardinality markers rotate
  with their anchor, edge labels ride along and keep clear of nodes and of
  each other, sequence lifelines take their
  messages and notes with them. Positions persist in the file - flowchart as
  **official mermaid v13 pin syntax** (`A@{ x: 40, y: 120 }`), every other
  pinnable family as plain mermaid comment lines (`%% me-pin Dog@{ x: 300, y: 40 }`)
  that mermaid ignores and other tools just see as comments (a block
  diagram never pins: its grid is the text). Flowchart
  pins are honoured at layout time by the editor's own **pin-aware layout
  plugin** (mermaid 13's stock layout ignores pins): mermaid itself routes
  the edges, draws the arrowheads on the right sides, places the labels and
  sizes the viewBox.
- **Subgraphs** grow around dragged members and travel when all their
  members move; dragging a subgraph moves all its members (one undo step).
- **Auto layout** (toolbar button and Diagram menu) drops every manual
  position in one undoable step and lets mermaid arrange the diagram again.
- **Multi-selection** (shift+click, Ctrl+A) with **align / distribute**
  (Diagram menu), **snap to grid** (View menu) and a **unified undo**:
  typing and visual edits interleave on one history, Ctrl+Z / Ctrl+Y
  everywhere.
- **Select and edit everything on the canvas**: in sequence diagrams,
  messages and notes are clickable (parallel messages map one-to-one) and
  frames (loop/alt/…) select on their label box — edit the condition, add
  messages or notes into a frame, delete a frame with its contents
- **Quadrant charts**: drag a point to where its data says it is — the
  drag writes the chart's own coordinates (`Task A: [0.5, 0.85]`, three
  decimals, never outside 0…1), so nothing editor-specific enters the
  file; a point is added from the palette where it is dropped (points that
  share a name are told apart); a point's label, position and styles
  (`radius`, `color`, `stroke-color`, `stroke-width` — a value mermaid
  rejects is never written), the title, both axis labels and the four
  quadrant labels edit in the properties panel, by double-click, or in one
  **Diagram ▸ Labels and axes** form
- **Timelines and gantt charts**: a time period, its events, the section
  names and the title of a timeline - and a task (its label and mermaid's
  own task data), the section names and the title of a gantt chart - are
  selectable and editable (palette chips per family), each written back in
  its own form; a label the grammar cannot express is refused rather than
  corrupted (a timeline's ` : ` split, a gantt task label's colon)
- **Block diagrams**: a **grid model with cell moves, not pins** -
  mermaid's block lexer treats line breaks as blanks (the grid fills in
  declaration order and wraps at `columns n`), so a drag moves the cell
  that declares the block; a chain splits at it and its links follow, so
  no edge is lost and none is invented. Blocks (label, mermaid's own
  shape wrapper, column span), links (the quoted label and the link
  token), composites and space cells edit in the panel and from the
  palette (every shape plus Block Arrow, Space Block, Composite Block);
  connect-by-drag writes the edge
- **Shape-true arrows and connection handles**: pinned flowcharts vary
  the official pin coordinates and let mermaid's own layout and renderer
  route and draw everything (side stubs, rounded routes and arrowheads
  on the shape's outline - diamond slants, circle arcs, rounded edges),
  never an editor-drawn line off the shape. Selecting a flowchart arrow
  shows **endpoint handles**: drag an end to another shape to rewire it in
  the mermaid text, or to a chosen side and position on a shape. The
  connection choice is stored in plain mermaid comments (`%% me-port`)
  and the link panel also offers **Source side** / **Target side**.
- **Rename** by double-click; **delete** with the Del key (deleting a node
  removes its edges)
- A properties panel edits labels, shapes, arrowheads (the whole **mermaid
  v13 arrow table** with its own names, activation shortcuts and central
  connections), cardinalities, members/attributes — and styling: a node's
  own `style` and the classes it carries (flowcharts, class and state
  diagrams), a link's own `linkStyle`, plus **Diagram ▸ Styles and classes**
  for the diagram's `classDef`s (add, rename, restyle, delete; the drawing
  follows live)
- **Help → About** shows the app info, the bundled engine versions and
  every third-party dependency with its license (MIT for the editor
  itself)

### Everything else (tier "preview")

All remaining mermaid 13 diagram families - agentflow, C4, architecture,
kanban, gitGraph, journey, radar, sankey,
xychart, treemap, packet, requirement, zenuml, usecase, cynefin and
anything unrecognized - render live from the text and stay editable there.
The New-diagram menu ships a render-tested template for each.

### Files

`.mmd` / `.mermaid` / `.txt` are edited as-is; in `.md` files the editor
edits the **first ` ```mermaid ` fenced block** and preserves everything
around it. **Tabs** keep several diagrams open side by side - each with
its own text, history and unsaved state (`+` for a new tab, `Ctrl+W` to
close one; opening a file fills the untouched tab or adds one). Open
(Ctrl+O), Save (Ctrl+S), Save As (Ctrl+Shift+S), drag-and-drop,
recent files, an unsaved-changes guard and dark/light/system skins are
built in. Export copies Mermaid text or SVG and saves SVG/PNG.

A file named on the command line opens at start
(`MermaidEditor.exe diagram.mmd`), and the editor is **single-instance**:
launching it again — or double-clicking a diagram — raises the window that
is already open and opens the file there, instead of starting a second
editor. To make your desktop do that for `.mmd` / `.mermaid`, run the
owner-run script for your platform once yourself — the app itself never
writes system state, every script works for the current user only (no
administrator rights) and every one has a dry run and an undo:

- **Windows**: `tools\register-file-association.ps1` (`-WhatIf` shows what
  it writes; `tools\unregister-file-association.ps1` undoes it)
- **Linux**: `tools/register-file-association.sh` (`--dry-run`;
  `tools/unregister-file-association.sh` undoes it) — a `.desktop` entry
  and the IANA-registered type `application/vnd.mermaid` (extensions
  `.mmd`, `.mermaid`) under `~/.local`
- **macOS**: `tools/make-macos-app.sh` (`--dry-run`) builds a minimal
  `MermaidEditor.app` around the portable executable — macOS opens
  documents through app bundles — and registers it with Launch Services;
  remove the bundle it prints to undo

### Keyboard shortcuts

| Keys | Action |
|---|---|
| Ctrl+O / Ctrl+S / Ctrl+Shift+S | Open / Save / Save As |
| Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) | Undo / Redo — one history for typing and visual edits, in every pane |
| Ctrl+A | Select every element on the canvas |
| Shift+click | Add / remove an element from the selection |
| Shift+drag on empty canvas | Marquee: select every element the rectangle touches |
| Delete | Delete the selection (every selected element; cascades edges) |
| F2 | Rename the selected element inline (double-click works too) |
| Ctrl+0 | Fit the diagram to the view |
| Esc | Cancel connect mode, close menus and dialogs |
| Mouse wheel / drag on empty canvas | Zoom / pan |
| View → Element palette (or the toolbar's Palette button) | Collapse / expand the element palette |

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
credits) · `tsc --noEmit` · ESLint · the headless engine test suite (560
tests: parse/serialize round-trips for every diagram family, visual ops,
path surgery, edge routing and pin-layout math, comment pins, **render
smoke tests** for every template, fixture and shape through mermaid 13 in
Node, the **render-parity gate** — stock mermaid's drawing of the original
text and of the engine's round-trip text must be identical for all 46
fixtures and every template, the **link-form gate** — every link form
mermaid documents (all 40 start/end combinations, the length table,
labels, chains, `&` groups, classes on link ends) is modelled, numbered
and drawn identically, the **quadrant-chart gate** — every statement of the
grammar round-trips in document order and draws identically, markup
included (the title's id is its statement ordinal, the first-declared
point is on top), nothing the corpus contains is left verbatim, and the
coordinate math a drag relies on equals mermaid's own layout, the **arrow
contract** — every arrow form the engine can write renders — and the
**element-coverage gate** — every diagram type and every element the
editor offers is exercised by a fixture) · `cargo
fmt --check` · `cargo clippy -D warnings` · **`cargo deny check licenses
bans sources`** (the `deny.toml` policy) · `cargo build --release` ·
`cargo test` · the **About-credits freshness check** (regenerates
`src-tauri/credits.txt` in memory and compares) · the **package-metadata
check** (one version in every manifest, and on Windows the built executable
reports it). It exits non-zero unless every step exits 0. Full output lands
in `gate-logs/`.

Real-pointer UI tests run against the built executable (CDP-driven; they
wipe the WebView cache and launch the app themselves — under a **separate
instance identity and settings directory**, so they are safe to run while
your own editor is open: they can neither hand it a file nor touch its
settings):

```bash
node tools/ui-run.mjs phase1     # boot, palette add/drag, panels, rename, delete
node tools/ui-run.mjs phase3     # connect + delete on flowchart/sequence/class
node tools/ui-run.mjs deltest    # cascade deletions
node tools/ui-run.mjs dragtest   # flowchart drag with arrow-follow and edge avoidance
node tools/ui-run.mjs dragtest2  # class/state/ER/mindmap/sequence drags, subgraphs
node tools/ui-run.mjs edittest   # unified undo, multi-select, align/distribute, snap, auto layout, palette
node tools/ui-run.mjs frametest  # sequence frames: select, edit, grow, delete; messages and arrows
node tools/ui-run.mjs styletest  # styling: node/class/state style, classes, class definitions
node tools/ui-run.mjs labeltest  # edge labels stay readable when edges are re-routed
node tools/ui-run.mjs linktest   # every link form survives the editor: open, labelled, combined links
node tools/ui-run.mjs quadtest   # quadrant charts: a point dragged to its coordinates, labels, styles, palette drop, the chart form
node tools/ui-run.mjs timelinetest  # timelines: periods, events, sections and the title edited in their own forms
node tools/ui-run.mjs gantttest  # gantt: tasks with mermaid's own task data, sections and the title
node tools/ui-run.mjs blocktest  # block: shapes, links, composites, space cells - and drags as cell moves
node tools/ui-run.mjs edgeattach  # arrows attach on shape outlines; drag endpoint handles to choose connections
node tools/ui-run.mjs tabtest  # tabs: per-document state, switching, closing with unsaved changes
$env:ME_UI_LAUNCH_FILE = "diagram.mmd"; node tools/ui-run.mjs launchtest  # a file named on the command line; a second launch hands over its file
node tools/ui-run.mjs renderall  # all 48 fixtures render; the editor canvas matches the plain mermaid render
```

Individual commands: `npm test` (engine), `npm run lint`, `npm run
typecheck`, `cargo test` (in `src-tauri/`).

## Releases

Each release is a portable one-file build per platform — no installer. A
version tag (`vX.Y.Z`) publishes it: the release workflow runs the gate on
Windows, Linux and macOS and attaches the three executables with SHA-256
sums, so nothing ships that a green gate did not build. `node tools/version.mjs
bump x.y.z` moves the version in every manifest at once (the gate fails when
they disagree, or when the executable does not report it).

## Project layout

| Path | What it is |
|---|---|
| `src-tauri/` | The Tauri shell: window, lifecycle, native dialogs, file IO, settings, clipboard — the only crate that talks to Tauri. |
| `frontend/engine/` | The pure-TypeScript editing brain: document model, per-family parsers and serializers, visual ops, path surgery, edge routing (`routing.ts`), the pin-aware layout post-pass (`pinlayout.ts`), official shape names (`shapes.ts`), layout pins (official and comment-carried), AST-id mapping, markdown-fence handling. No DOM, no Tauri — fully unit-tested. |
| `frontend/editor/` | The DOM layer: canvas (mermaid render, pin wraps, edge routing via `edges.ts`, selection/drag, overlay), the registered pin-aware mermaid layout (`pinlayoutPlugin.ts`), sequence layout surgery (`seqdom.ts`), icons (`icons.ts`: lucide for the chrome, mermaid's own drawings as shape thumbnails), text pane (CodeMirror 6 with `@mermaid-js/language-service-codemirror`: diagnostics, completion, highlighting), output pane, properties panel, sync controller (history), app shell. |
| `frontend/bridge/` | The only module allowed to import `@tauri-apps/*`. |
| `frontend/contract/` | The IPC wire types (mirror of the shell commands). |
| `tools/` | Frontend bundler, engine bundler, icon generator, About-credits generator, verification-gate driver, version check and bump (`version.mjs`), CDP UI-test runner/driver. |
| `tests/` | Headless engine tests (Node's test runner). |
| `dist/` | The built static tree the binary embeds (placeholder committed). |

## Architecture in one paragraph

The editor is **model-driven**: text in → tolerant per-family parser →
`MeDoc` (a structured model; unknown constructs are kept verbatim) → visual
ops mutate the model → deterministic serializer → mermaid text → mermaid 13
renders it. "What you see" is mermaid's own rendering, so the promise is
honest: if mermaid accepts the text, you see the same diagram any other
mermaid tool would show - and the **render-parity gate** keeps that promise
testable: for every fixture, stock mermaid draws the original text and the
engine's round-trip text identically. Manual layout: mermaid v13's official
node-pin syntax for flowcharts, plain `%% me-pin` comment lines for every
other visual family (the engine extracts and re-emits them). Flowchart pins
are honoured by the editor's registered **pin-aware layout plugin** (mermaid
13's stock layout ignores pins); during a drag the canvas re-routes edges
between the live boxes (`frontend/engine/routing.ts`), and the commit hands
the result to the layout. Element names come from one table of mermaid v13's
own Shape / Semantic / Short names (`frontend/engine/shapes.ts`). Click-to-
source mapping rides mermaid 13's `data-ast` attributes.

## Status

v0.1.7 - the project is 0.x software. Drag works in every visual family
with re-routed edges that detour around nodes in their way, following
arrowheads and labels, and subgraphs that follow or travel with their
members; sequence frames (loop/alt/par/opt/break/critical/rect) are
structured, editable elements, and every arrow of mermaid v13's table -
activation shortcuts and central connections included - round-trips
losslessly; an Auto layout button, multi-selection with align/distribute,
grid snap and a unified undo history round off the editing flow; every
element of every mermaid 13 diagram is exercised by the fixture corpus and
gated for coverage and render parity. Open on the roadmap: label-collision
refinement inside mermaid's layout engine, and group-relative pin semantics.

## License

MIT — see [LICENSE](LICENSE).
