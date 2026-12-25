# Changelog

All notable changes to MermaidEditor, newest first. Versions follow
[Semantic Versioning](https://semver.org/); each release is a portable
one-file build per platform, built by the verification gate (Tauri bundling
is off by design - there is no installer).

## [0.1.14] - 2026-12-25

Arrows connect to the shape itself - drawn by mermaid's own layout and
renderer from the pin coordinates - and their endpoints can be dragged
to choose where they connect.

### Added

- **Endpoint handles on selected flowchart arrows**: selecting a link on
  the canvas shows a handle on each end. Dragging a handle chooses which
  shape it connects to (the shape under the drop, else the nearest within
  reach, else the shape it already belongs to - a connection never floats
  in space), which side of that shape and the position along that side.
  Dropping on a different shape also rewrites the link's endpoints in
  mermaid's own syntax (`A --> B` becomes `A --> C`). The side/position on
  a shape travels as a plain mermaid comment (`%% me-port from>to
  target=right:30`), which stock mermaid ignores (render parity
  unchanged); the link properties panel gained **Source side** and
  **Target side** selectors for the same choice without dragging.

### Changed

- **Shape-true arrow connections from mermaid's own layout**: for pinned
  flowcharts the editor now varies node `x`/`y` (`A@{ x, y }` pins) and
  lets mermaid's own layout pipeline do the rest - `layered` plus
  `honourSides` (mermaid's side router: perpendicular side stubs,
  right-angle wall-avoiding runs, label placement, parallel-end
  spreading) followed by flowchart's own renderer, which draws curves
  with mermaid's pen, places arrowheads at mermaid's computed tips and
  insets route ends from box sides **onto each shape's drawn outline**
  (diamond slants, circle arcs, stadium curves). The editor no longer
  re-draws committed flowchart edge paths with DOM overrides at rest.

### Tests

- `tests/edgeattach.test.mjs` + `tests/svggeo.mjs` measure arrowheads and
  path ends against the drawn shape outlines (full SVG path/circle/
  polygon sampling, never bounding boxes), across all **38 palette
  shapes** from 6 directions (228 cases), with negative controls.
- New real-pointer UI phase `npm run ui:edgeattach` (`tools/ui-run.mjs
  edgeattach`): drags the starter's `Start` block around `Decision` and
  verifies the arrow on the diamond's slanted outline, then drags arrow
  endpoints to another shape and to chosen sides.

## [0.1.13] - 2026-12-24

Arrow connection and graphical connect: arrowheads land on their named
boxes instead of inside them, parallel lanes and self-loops stay attached
when elements move, block arrows follow live drags, and connect mode
connects by drag.

### Added

- **Drag-to-connect in connect mode** (flowchart, class, state, ER,
  sequence, block - every family the existing connect mode supports):
  press a box and drag to draw a live rubber-band arrow from the source's
  border to the hovered target's border (with a target highlight ring), and
  release on the target to connect. Releasing on empty canvas or pressing
  `Esc` mid-drag cancels without writing an edge or leaving preview marks;
  the existing click-source-then-click-target gesture works unchanged, and
  source selection rings remain pin-aware. New real-pointer phase
  `npm run ui:arrowtest` (`tools/ui-run.mjs arrowtest`).

### Fixed

- **Arrowheads buried inside boxes on re-route**: mermaid stops a path
  short of its box border (about 13.5 units for flowchart arrowheads) and
  extends the marker tip past the path end. The canvas router and detour
  router placed the *path* end on the border, which drove arrow tips inside
  the target's fill (hidden under the node). Re-routes now measure each
  end's base path-to-border clearance on the un-wrapped auto-layout box and
  pull path endpoints out along the border normal by that clearance, so
  arrow tips land at mermaid's own gap outside the new border.
- **Parallel lanes detached from narrow boxes and stacked on corners**:
  lateral lane shifts pushed endpoints off box sides into empty space on
  both the live canvas (`routeEdge`/`detourRoute`) and the pin-aware layout
  plugin (`pinlayout.ts`), and independently clamped lanes piled onto the
  same corner point. Lane offsets now slide along each box's own side
  border and compress evenly via `laneMax` on short sides so distinct lanes
  keep distinct, on-border anchors; detour legs also separate at both ends.
- **Self-loops torn apart when their node moves**: mermaid self-loops are
  `L`/`A` rounded polylines, but path surgery moved only the first and last
  vertices (plus nonexistent bezier neighbours) and emitted stale arc
  endpoints - the loop body stayed behind while its endpoints and arrowhead
  moved. Equal end shifts now rigidly translate the whole path
  (`translatePathD`), and `pathsurgery` normalizes arc endpoints to
  absolute coordinates so partial shifts update arc ends too.
- **Block links frozen during a live cell drag**: block edges had
  `from`/`to` unset on the canvas (`modelEdgeEnds` omitted `block`), so
  re-routing never treated them as displaced and arrows stayed at their old
  positions while a block was dragged. Block chain links now carry their
  model `from`/`to`, so incident arrows re-route live during a cell drag.
- **Connect-source highlight disappearing while the source stayed armed**:
  `drawSelection` removed the source ring on every render and selection
  change without re-drawing it, and `buildOverlay` left `connectFrom` armed
  without a ring - so the next click connected from an invisible source.
  Both paths now call `drawConnectSourceRing()`, which keeps one ring on
  the live armed source, clears it once connected or disarmed, clears an
  armed source whose node no longer exists, and gives the ring
  `pointer-events: none` so it never eats a click.
- **Path surgery corrupting `H`/`V` path segments**: `absolutize` kept `H`/`V`
  segments with `{x, y}` point pairs (which `emit` then wrote as `H x y`,
  invalid SVG coordinate arity) and never advanced the current point across
  multi-value `H`/`V` commands. `H`/`V` are now normalized to absolute
  single-point `L` segments, so `shiftPathD` and `translatePathD` preserve
  every vertex.
- **UI battery phases exiting 0 on failed checks**: every phase in
  `tools/ui-drive.mjs` ended in `process.exit(0)` even when its checks had
  printed `FAIL` lines, and `tools/ui-run.mjs` forwarded only that exit
  code. Every phase now exits through `exitPhase()` (non-zero if any check
  failed), and `ui-run.mjs` also tees and captures driver output and fails
  on any `FAIL  ` line via `tools/ui-verdict.mjs` (negative-control tested
  in `tests/uigate.test.mjs`).
- **`ui-run.mjs` WebView2 cache wipe races (`EPERM` / phantom runs)**:
  `.webview2-data` was deleted *before* stale port-9223 test instances were
  stopped and without retry, and `child.kill()` was fire-and-forget with an
  immediate `process.exit()`. The runner now stops only its own provable
  stale port-9223 instances first, retries the `rmSync` wipe for transient
  lock release (`maxRetries`/`retryDelay`), and on every non-`phase1` exit
  (including driver failure or unknown phase) terminates only its own
  spawned child handle and awaits its close before exiting.

## [0.1.12] - 2026-12-21

Multi-document tabs and a CodeMirror 6 text pane with mermaid's own
language service - the two open ROADMAP items.

### Added

- **CodeMirror 6 text pane** through the official
  `@mermaid-js/language-service-codemirror`: live diagnostics, completion,
  hover and per-type highlighting from mermaid's own language service
  (every installed diagram grammar), replacing the hand-rolled
  highlighter. Versions are pinned exactly as the item required
  (`@mermaid-js/language-service[-codemirror]` 13.0.0 beside the pinned
  engine, `@lezer/lr` at the 1.4.2 the tokenizers are tested against).
  Undo and redo stay the app's history - it interleaves text edits with
  visual ops - so the pane consumes `Ctrl+Z`/`Ctrl+Y` before CodeMirror's
  own history sees them. The pane keeps its API (value in/out, the parse
  error line, the selected entity's line, focus), so the sync controller
  and the UI test driver speak to it unchanged.

- **Multi-document tabs**: every open document is a tab with its own text,
  model, undo/redo history and dirty state - captured when the tab goes to
  the background and restored when it comes back, selection included. New
  and Open fill a pristine, untouched tab or add one (nothing prompts:
  no document is ever discarded to open another), a file already open
  switches to its tab instead of opening twice, and closing a tab resolves
  its unsaved changes (the window close resolves every dirty tab). The
  `+` next to the tabs opens the New menu; `Ctrl+W` and File ? Close tab
  close the active tab, and the last one closed leaves a fresh starter.

## [0.1.11] - 2026-12-21

Block diagrams edit visually - a grid model with cell moves, not pins -
and gantt charts join the visual families.

### Added

- **Block diagrams edit visually**: a grid model with **cell moves**, not
  pins. mermaid's block lexer treats line breaks as blanks - blocks fill
  the grid in declaration order and wrap at `columns n` - so moving a cell
  is moving the statement that declares the block, and a drag does exactly
  that. A chain splits at the dragged block: only its cell moves, its
  links follow as their own statements (a repeat mention takes no cell),
  so no edge is lost and none is invented. Blocks (the label, mermaid's
  own shape wrapper, the column span), links (the quoted label and the
  link token), composites and space cells are selectable and editable;
  the palette offers every shape under mermaid's own names plus the
  special blocks (Block Arrow, Space Block, Composite Block), and
  connect-by-drag writes the edge. Keywords follow mermaid's own
  boundaries - `class["x"]` is a BLOCK named `class`, `columns` is an id
  unless it carries `auto` or digits, `class a , b x` does not split and
  stays as written. `tests/block.test.mjs` (16 checks) proves through
  stock mermaid that the corpus draws identically after the round trip
  with nothing left verbatim; `elements-block.mmd` covers every element;
  `blocktest` drives it with real pointer input.

- **Gantt charts edit visually**: the family moved from live preview to
  visual editing. A task (its label and mermaid's own task data - an id, a
  start, a length, `milestone`, the `done`/`crit`/`active` statuses, kept
  as written), the section names and the title are selectable and
  editable; the palette adds tasks and sections where the grammar reads
  them back. The statements keep mermaid's order - it numbers the task
  bars (`task0`, `task1`) and the id-less tasks' ids by it - and the
  canvas maps each bar by the id the tags give (`t:<id>`), never by
  position (the bars are drawn date-sorted). A task label may never hold a
  colon (the first one splits the statement), so a rename refuses one;
  what mermaid splits in ways this engine cannot reproduce (`;` keeps the
  separator in the next statement's label) stays verbatim.
  `tests/gantt.test.mjs` proves through stock mermaid that the corpus
  draws identically after the round trip and that what mermaid rejects or
  warns about is kept as written; `elements-gantt.mmd` covers every
  element; `gantttest` drives it with real pointer input (24 checks).

## [0.1.10] - 2026-12-21

Timelines are edited visually - a period, its events, the section names
and the title, each written back in its own form - and the render-parity
gate can no longer pass a drawing that differs.

### Added

- **Timelines edit visually**: the family moved from live preview to visual
  editing. A time period, its events, the section names and the title are
  selectable on the canvas and editable in the properties panel, inline, or
  from the palette (Period, Event, Section). Each is written back in its
  own form - `2004 : A : B`, `section One`, `title T` - and a label the
  grammar cannot express (`A : B`: the statement splits on ` : `) is
  refused rather than corrupted. The model keeps mermaid's statement order
  (it numbers periods `per:N`, events `ev:N.M`, sections `sec:N` by it).
  `tests/timeline.test.mjs` proves through stock mermaid that every
  document of its corpus draws identically after the round trip - nothing
  left verbatim - and that what mermaid rejects is kept as written;
  `timelinetest` drives it with real pointer input (29 checks).

### Fixed

- **The render-parity comparison could not fail**: it compared two fresh
  signature objects with `===`, which is always false, so every parity
  check had been running the loose fallback (element counts and texts, no
  geometry). A `timeline TD` document that draws a different layout from
  `timeline` passed it. The comparison is field by field now, and the
  fixes it demanded: a class applied twice is drawn twice (`rect:::x` +
  `class rect x` draws `x x`), a `:::cls` marker stays on its state
  transition (its statement is one mermaid counts edges by), and a state
  diagram's unstructured lines (notes among them) keep their line - a note
  moved to the end renumbers every edge after it. Every fixture and
  template passes the exact comparison now.

## [0.1.9] - 2026-12-21

Class and state diagrams are styled from the panel like flowcharts, and
the editor can be made the handler for `.mmd` / `.mermaid` files on Linux
and macOS too (owner-run scripts, as on Windows).

### Added

- **Styling panel for class and state diagrams**: the same **Diagram ▸
  Styles and classes** a flowchart has (add, rename, restyle, delete
  `classDef`s; the drawing follows live) now works there, and a class's or
  state's own properties gained **Style** and its **Classes** toggles. Each
  family writes its own attachment form - `class Name:::cls` in a class
  diagram (mermaid's flowchart-style `class A,B cls` *declares a junk class
  named "A B cls"* there), `class A,B cls` in a state diagram - and a
  state's `:::cls` on a transition end is read as the attachment it is.
  `classDef`, `class` and `style` are structured statements now (they were
  verbatim); what mermaid rejects or ignores stays as written (`class A big`
  in a class diagram, a bare `A:::big` line in a state diagram - mermaid
  warns and draws nothing for it - and `[*]:::big --> B`). Proven through
  stock mermaid (render parity for the extended `elements-class.mmd` and
  `elements-state.mmd`; the same result whatever order the statements come
  in) and with real pointer input (`styletest`, 30 new checks).

- **File associations for Linux and macOS**: owner-run scripts like the
  Windows ones, each with a dry run and an undo. Linux writes a `.desktop`
  entry and the IANA-registered type `application/vnd.mermaid` (extensions
  `.mmd`, `.mermaid`) under `~/.local` and sets the default handler;
  macOS's `tools/make-macos-app.sh` builds a minimal `MermaidEditor.app`
  around the portable executable (macOS opens documents through app
  bundles) and registers it with Launch Services. The app itself never
  writes system state.

## [0.1.8] - 2026-12-21

Quadrant charts are edited visually - a point is dragged to where its data
says it is - and a flowchart link takes its own style from the properties
panel.

### Added

- **Link styles from the properties panel**: a flowchart edge's properties
  gained **Style**, its own `linkStyle` statement (`stroke:#f66,
  stroke-width:2px`), drawn on that link in the canvas and the output.
  `linkStyle` is structured per edge now: the parser resolves
  `linkStyle <n>` and `linkStyle <n>,<m>` onto the edges and
  `linkStyle default` onto the diagram, and the serializer writes each
  statement with its edge's number - so a style follows its link through
  deletes and reorders instead of silently moving to another one. The
  numbers count mermaid's links, which is the engine's edge order (the
  link-form gate proves it for every form); when a document still has a
  verbatim line that might be a link mermaid counts, the statements are
  left as written rather than resolved onto the wrong edges. Proven
  through stock mermaid (the link named is the link recoloured, before
  and after the round trip and after an edit) and in `styletest`.
- **Quadrant charts edit visually**: the family moved from live preview to
  visual editing. Drag a point and the drag writes the chart's own
  coordinates (`Task A: [0.5, 0.85]`) - three decimals, never outside 0…1,
  spelled the only way mermaid's lexer accepts - so nothing editor-specific
  enters the file; add a point from the palette where it is dropped
  (points that share a name are told apart); edit a point's label, position
  and styles (`radius`, `color`, `stroke-color`, `stroke-width`; a value
  mermaid rejects is never written), and the title, both axes and the four
  quadrant labels in the properties panel, by double-click, or in the new
  **Diagram ▸ Labels and axes** form. The model is mermaid's statement list
  in document order - the order is part of the drawing: the first-declared
  point is on top, the title's id is its statement ordinal; a repeated
  `title`, `quadrant-N` or axis statement yields to the last one, as in
  mermaid. `tests/quadrant.test.mjs` proves through stock mermaid that 25
  documents draw identically after the round trip, markup and warning set
  included, with nothing left verbatim, and that the drag's coordinate
  math equals mermaid's own layout; `quadtest` drives it with real pointer
  input (79 checks).

## [0.1.7] - 2026-12-21

Releases build themselves, the executable finally knows its own version,
flowcharts can be styled from the properties panel, every link form mermaid
accepts is editable, and the palette shows mermaid's own drawings.

### Added

- **Single instance, and a file on the command line**
  (`tauri-plugin-single-instance`, the first-party plugin):
  `MermaidEditor.exe diagram.mmd` opens that file at start - a relative
  path against the launching directory, anything that is not an existing
  file ignored. Launching again, or double-clicking a diagram once the
  owner ran the association script, raises the window that is already open
  and opens the file there (through the unsaved-changes guard) instead of
  starting a second editor. `tools\register-file-association.ps1` /
  `unregister-file-association.ps1` register and remove the `.mmd` /
  `.mermaid` handler for the current user - owner-run, `-WhatIf` shows
  what they write; the app itself never touches the registry. Proven with
  a real second process in `tools/ui-run.mjs launchtest`.
- **A link-form gate** (`tests/links.test.mjs`, 90 checks through stock
  mermaid): every link form mermaid documents - all 40 start/end
  combinations, the length table, inline and pipe labels, chains and `&`
  groups, links to subgraphs, classes on link ends - must be modelled with
  as many edges as mermaid draws, in mermaid's own numbering (what
  `linkStyle <n>` counts), with the right line, ends, length and label,
  and must round-trip to text mermaid draws identically; the forms mermaid
  rejects must stay verbatim. The fixture parity gate never saw the broken
  forms because no fixture contained them - this gate enumerates them.
- **Label-collision refinement**: an edge label keeps its route's midpoint
  when that is clear, and otherwise moves to the nearest clear point along
  its own route - off the nodes and off the labels placed before it; only
  when the whole route is covered does it step beside the route (a label
  next to its edge still reads as its label, one under a node does not).
  Applied by the canvas router during drags and by the pin-aware layout
  (so the committed drawing and the output pane agree), which also covers
  a pinned node landing on a stock-placed label. Labels are sized by what
  is actually drawn (mermaid's label rect, the layout graph's measured
  size). Proven headlessly (`placeLabel` unit tests; a node pinned onto an
  edge label through real mermaid) and live (`tools/ui-run.mjs labeltest`:
  two parallel labelled edges, lanes 18 apart and labels 24 tall).
- **Styling panel for flowcharts**: a node's properties gained **Style**
  (its own `style` statement) and **Classes** (one toggle per class
  definition of the diagram). **Diagram ▸ Styles and classes…** lists the
  diagram's `classDef`s - each with a fill swatch, an editable name and
  style text and its member count - to add, rename, restyle or delete;
  renaming carries the members along, deleting removes the assignments.
  Names are made safe for mermaid's lexer (`class-2` would be read as the
  keyword `class`), a new class starts from the docs' own `classDef`
  example (a style-less `classDef` is invalid), and an emptied style or a
  refused name is put back in the field instead of becoming an undo step.
  Everything reaches the drawing: a contract test renders the styled nodes
  through stock mermaid (the class on the node group, the styles as inline
  attributes of the shape, a node's own style winning where it names the
  same property), and `tools/ui-run.mjs styletest` drives it with real
  clicks (42 checks). Class and state diagrams keep `classDef`/`style` as
  verbatim lines - the panel is flowchart-only for now.
- **Tag-driven release workflow** (`.github/workflows/release.yml`): a
  pushed `vX.Y.Z` tag runs the full gate on Windows, Linux and macOS
  (`verify.yml` is now a reusable workflow, so the gate is defined once)
  and publishes the GitHub release with the three executables, the tagged
  commit's CHANGELOG section and SHA-256 sums. Nothing is published unless
  every gate job passed, any ref other than a version tag is refused before
  the gate starts, and re-running a release replaces its assets instead of
  duplicating them.
- **Gate step 11 - package metadata** (`tools/version.mjs`): one version in
  `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock` and
  `tauri.conf.json`, and on Windows the built executable's own version
  resource. `node tools/version.mjs bump x.y.z` moves every place at once
  and regenerates the credits, so a bump cannot miss a file again.

### Fixed

- **Documents with ordinary links were broken in the editor.** The canvas
  renders the engine's round trip of the text, and for several link forms
  mermaid accepts that round trip was wrong: an open link `A --- B` came
  back as the invalid `A -- B` (the canvas showed "Unclosed edge label"),
  and `B -- Yes --- C` was read as a chain through a new node named "Yes" -
  the text pane was rewritten with a different diagram. Found while
  preparing edge styling, fixed at the root, the hand-kept token table:
  - The link table is now generated from mermaid's rule (`<start><line><end>`;
    4 starts x 4 ends on solid and thick links, 4 x 2 on dotted ones, an
    open link one dash longer). Of the 40 combinations mermaid 13 draws,
    23 were not modelled (kept as raw lines: not selectable, editable or
    followed by a drag) and two (`<-.->`, `<==>`) were modelled with their
    start arrowhead dropped.
  - Inline labels work on open links (`B -- Yes --- C`), on dotted links
    (`B -. No .-> D`) and on longer links (`A -- long ----> B`, the extra
    dots of a dotted one included) - and can no longer be mistaken for a
    chain: an open chain `A --- B --- C` stays a chain.
  - Longer links start one character past the canonical form, so `--->`
    and `===>` (length 2 in mermaid's table) are recognised.
  - `a --> b & c--> d`: an id group between two links is target of the
    first and source of the second, as in mermaid.
  - `id:::class` on a link end attaches the class to the node. The pattern
    matched two colons (`rect::x`, a syntax mermaid does not have) and
    never mermaid's three, so no link with a `:::` had ever been modelled;
    the "class attachment used" coverage check was satisfied by `class`
    statements instead.
  - The forms mermaid rejects (`-.o-`, `o--`, `A:::a:::b --> B`, ...) stay
    verbatim and are never written: a dotted link has no circle or cross
    end, so the properties panel does not offer one, and the engine turns
    that combination into an arrowhead rather than into invalid text.
  - A link's label is now a click target for the link (users click the
    word, not the one-pixel line).
- **The first run of the release workflow failed after the gate**: the
  publish step moved each executable onto a path that was still its own
  artifact directory. The two shell steps are scripts under `tools/` now,
  tried locally against a simulated artifact layout with negative controls
  (a missing platform, an artifact holding two files, an undocumented
  version) before a tag ran them again.
- **The UI test runner killed every `MermaidEditor.exe` by name** before
  each phase - the editor the user has open included, against the repo's
  own rule. It now stops only a stale instance it can prove is its own
  (listening on the test port **and** running the gate executable) and
  refuses to run if anything else holds that port. Test instances run under
  their own identity (`MERMAID_EDITOR_INSTANCE`): separate single-instance
  key and separate settings directory, so the battery cannot hand a file to
  the user's editor, focus it or touch its settings.
- **An added element can no longer land outside the view**: a flowchart
  node is pinned where it was dropped, but an element without a free
  position (a sequence participant or frame, a class, ...) is appended at
  the end of the layout - in a narrow canvas that put it off-screen with
  nothing to show for the add. The editor now fits the diagram when
  something just added is not fully visible.
- **Every shipped executable reported version 0.1.0**: `tauri.conf.json`
  had kept the first release's version, and that literal is what
  tauri-build writes into the executable's FileVersion / ProductVersion -
  what Explorer and the OS show. The publisher and copyright are set too
  (`McNopper` instead of the placeholder derived from the app identifier).
- The gate's `cargo build --release` watches `dist/` (`build.rs`), so the
  embedded frontend bundle is guaranteed to be the one built in the same
  gate run.
- CI actions moved off the deprecated Node 20 runtime (`actions/checkout`
  v7, `setup-node` v7, `upload-artifact` v7, `download-artifact` v8), and
  the release artifacts are named after the runner's real architecture.

### Changed

- **Icons instead of font characters.** The established-library evaluation
  (ROADMAP v0.4) is settled with measurements:
  - *Chrome icons* - toolbar chevrons, undo/redo, zoom, the palette's
    non-shape chips - now come from **lucide** (ISC): 15 icons, bundled
    offline through its tree-shaken ESM entry; the whole frontend bundle
    grew by 7.9 KB.
  - *Shape chips* show **mermaid's own drawing of the shape**: one diagram
    with a node per shape is rendered on first use and everything of each
    node except its label becomes the chip's thumbnail (38 shapes from one
    render). A general icon set has no rounded rectangle, parallelogram or
    trapezoid, and a hand-drawn look would drift from the pinned renderer;
    taken from the renderer, the chip always shows the shape the user gets.
  - *svg-pan-zoom (29.8 KB minified) and interact.js (98.2 KB minified)*
    were measured against the in-house interaction layer and **not**
    adopted: the canvas's pan/zoom is a plain `translate() scale()` on a
    wrapper that the pin arithmetic converts through (`sizeSvgForGeom`,
    `rootRect`) - a library-owned viewport would fight it - and the drag
    path is not raw pointer plumbing but live edge re-routing, pin writes,
    snapping, multi-select and group travel, proven by real-pointer tests.
    The chips' labels keep their room: the longest name still fits on one
    line (the test reports the pixel deficit when it does not).

## [0.1.6] - 2026-12-20

Sequence editing depth and edge-routing feel: frames as editable elements,
the complete mermaid v13 arrow table (with two engine output bugs fixed on
the way), edge avoidance for re-routed edges, and the two feel fixes.

### Added

- **Sequence frames as editable elements**: `loop`, `alt`, `par`, `opt`,
  `break`, `critical` and `rect` parse into structured, nestable items
  (`SeqFrame` with branches) instead of verbatim lines. The palette offers
  a "Frames" category; a frame selects on its label box, shows Kind,
  Condition and content count in the properties panel, grows through
  **Add message** / **Add note** (into its last branch), and Delete removes
  the frame with everything inside it. The text cursor on a frame's opener
  line selects the frame, and a selected frame highlights its source line.
- **The complete sequence arrow table**: all 18 forms mermaid v13 accepts —
  `->`, `-->`, `->>`, `-->>`, `<<->>`, `<<-->>`, `-x`, `--x`, `-)`, `--)`
  and the eight half arrows (`-|/`, `--|/`, `/|-`, `/|--`, `-//`, `--//`,
  `//-`, `//--`) — parse, serialize and round-trip losslessly under the
  docs' own names ("Solid line with reverse top half arrowhead" ...).
  Activation shortcuts (`A ->>+ B` activates the target, `B -->>- A`
  deactivates the source) and central connections (`A()->>B`, `A->>()B`)
  are message properties with panel controls; mermaid 13 accepts either on
  one message, never both - the combination stays verbatim for the renderer
  to report. A contract test (`tests/parity.test.mjs`) renders every token
  and flag combination the engine can write through stock mermaid.
- **Edge avoidance**: an edge whose straight route crosses another node
  detours orthogonally around it (over/under for horizontal edges,
  left/right for vertical ones) instead of crossing - live while dragging
  (a node dragged into the way pushes the edge around; dragged away the
  detour releases), and in the pin-aware layout so the committed drawing
  matches (`frontend/engine/routing.ts`: `detourRoute`, `segmentHitsBox`,
  `polylinePath`/`polylineMid` with tests).
- **Sequence messages are selectable on the canvas**: a hit band over the
  message line and its text, parallel messages mapping one-to-one (the
  same `m:A>B` token is shared by every `A->>B`), the properties panel
  editing message text, arrow, activation and central connection,
  double-click rename and Del - including messages inside frames.

### Fixed

- **The engine could write text that mermaid rejects**: the "Open" (`-o`)
  and "Bidirectional" (`<->>`) arrow options are syntax errors in mermaid
  13 (and a valid `<<->>` round-tripped to `<->>`); `--x` round-tripped to
  `-x`, silently turning a dotted line solid. The eight half-arrow forms
  the docs list with a bare `|` or `\` (`-|`, `|-`, `-\`, `\-`) are also
  rejected by 13.0.0 - all of these now stay verbatim instead of being
  rewritten, and only verified forms are offered.
- Undo in the text pane kept the caret where it was instead of jumping to
  the end of the text (caret restored, clamped to the new value).
- Splitter widths persist across launches (`paneWidths` in the settings
  file, clamped to half the window); the settings loader no longer drops
  unknown keys it does not know about yet.

### Changed

- Sequence serialization is canonical: implicit participants declared,
  spaces around ids, markers glued (`A()->>()B`), the activation shortcut
  glued to the arrow (`A ->>+ B : on`).
- `docStats` counts messages and verbatim lines inside frames (a framed
  diagram is no longer reported as degraded).
- Element coverage (`tests/elements.test.mjs`) now asserts every frame
  kind, branch keyword, arrow form, activation and central connection of
  the sequence fixture structurally - not just as raw text.

## [0.1.5] - 2026-12-20

Mermaid v13 fidelity: a pin-aware layout plugin, official names everywhere,
lossless element support, and two new gates - render parity against stock
mermaid and element coverage.

### Added

- **Pin-aware layout plugin** (`mermaid-editor-pin`, `frontend/engine/
  pinlayout.ts` + `editor/pinlayoutPlugin.ts`): mermaid 13's built-in
  layout *ignores* `A@{ x, y }` pins (it warns `LAYOUT_PIN_IGNORED`); the
  editor now registers a layout that runs the stock engine and then
  places pinned nodes, re-routes their edges, rotates the arrowheads,
  places the labels, grows subgraphs around moved members and sizes the
  viewBox - at layout time, identically in the canvas and the output pane.
  Headless proof in `tests/pinlayout.test.mjs` through real mermaid.
- **Every official v13 shape, losslessly**: all 38 named shapes of the
  shape reference (`@{ shape: doc }` ...) parse, serialize and render;
  the palette offers 24 of them under "More shapes", the properties panel
  and the Diagram menu list them all.
- **Official names** (`frontend/engine/shapes.ts`): shapes carry mermaid
  v13's Shape Name / Semantic Name / Short Name (Rectangle, Rounded
  Rectangle, Framed Rectangle, Lean Right, Trapezoid Base Bottom ...);
  the diagram titles follow the v13 docs navigation (Sequence Diagram,
  Entity Relationship Diagram, GitGraph (Git) Diagram, Pie Chart ...).
- **Element fixtures** (`testdata/diagrams/elements-*.mmd`): one
  "every element" fixture per editable family - every shape, link style
  and arrowhead, message arrow, frame and note form, relation kind,
  cardinality, state stereotype, mindmap shape, pie element - gated by
  `tests/elements.test.mjs`.
- **Render-parity gate** (`tests/parity.test.mjs`): for all 45 fixtures
  and every template, stock mermaid's drawing of the original text and of
  the engine's round-trip text must be identical (structure where mermaid
  itself jitters: cynefin boundaries, state layouts). In the UI,
  `renderall` proves the editor canvas matches the plain mermaid render of
  the same text for every fixture.
- Palette chips never break their text (one line per official name); the
  palette collapses via the toolbar's Palette toggle and View menu,
  persisted.
- Ctrl+0 fits the diagram (the documented shortcut now exists).

### Fixed

- Engine output that mermaid 13 rejected or drew differently, all found
  by the parity gate: ER "one or more" on the right is `|{` (we wrote the
  rejected `{|`), multi-word ER labels are quoted, pie `showData`/`title`
  are written on the header line (separate lines are ignored by mermaid),
  class generics stay on the declaration (`class Animal~T~` no longer
  splits the class in two), `namespace` blocks keep their classes,
  `Animal <|.. Cat` is a realization relation (the table had a token that
  is not mermaid syntax), state diagrams are emitted in statement order
  with `<<fork>>`/`<<join>>`/`<<choice>>` kept on their states, Text Block
  uses `A@{ shape: text, label: "..." }` (`A "..."` is invalid).
- Flowchart parser gaps: metadata-defined nodes at either end of an edge,
  `id:::class` edge ends, the bidirectional `<-->` link, longer links
  (`----->`, kept as `minLen`), lowercase `note` in sequence diagrams,
  sequence `box ... end` keeps its participants, mindmap `))bang((` and
  explicit node ids (`root((Mindmap))` keeps `root`), an edge to a
  subgraph id no longer creates a phantom node with the subgraph's id.

## [0.1.4] - 2026-12-20

Editing depth: an Auto layout button, unified undo, multi-selection with
align/distribute, and grid snap.

### Added

- **Auto layout** button (and Diagram menu entry): one undoable op drops
  every manual position — flowchart `@{ x, y }` pins and `%% me-pin`
  comment pins alike — so mermaid arranges the diagram again, then the
  view fits it.
- **Unified history**: text edits are undo steps now (a typing burst
  coalesces into one), so undo interleaves correctly with visual ops.
  Ctrl+Z / Ctrl+Y always go through the app history, inside the text pane
  too.
- **Multi-selection**: shift+click adds nodes, Ctrl+A selects all, dragging
  a selected node moves them all, Delete removes them all — each as one
  undo step.
- **Align** (left / center / right / top / middle / bottom) and
  **distribute** (horizontal / vertical) in the Diagram menu for every
  draggable family; sequence participants get the horizontal tools only.
- **Snap to grid** (View menu, persisted): drag deltas land on the 10-unit
  grid.

### Fixed

- Undo on the canvas after typing no longer reverts to the last visual op
  and discards the typed text (text edits never entered the history).
- Group selection highlights use the cluster's drawn rect; extra
  selections get their own marker style.

## [0.1.3] - 2026-12-20

Drag everywhere, with real routing — the remaining layout-quality topics
of the roadmap.

### Added

- **Drag for every visual family**: class, state and ER entities, mindmap
  nodes and sequence participants (horizontal — their lifelines define the
  message columns) are draggable like flowchart nodes. Positions persist
  as plain mermaid comment lines `%% me-pin key@{ x, y }` (svg user units,
  element top-left): mermaid ignores comments in every family, other tools
  see a comment, and the engine extracts/re-emits them sorted and prunes
  them when their element is deleted. Flowchart keeps the official
  `A@{ x, y }` pin syntax.
- **Edge routing to moved nodes**: an edge whose end moved is re-routed —
  anchors on the node borders along the center line, mermaid-style cubic
  curves, lane offsets so parallel edges stay apart — instead of keeping
  the auto-layout shape. Arrowhead and cardinality markers translate and
  rotate with their anchor; labels sit on the new curve's midpoint.
  Covers flowchart, class, state, ER and mindmap (branch curves).
- **Sequence drags move the lifeline's dependents**: message line ends,
  labels, arrowheads and sequence numbers follow; notes over the dragged
  participant stretch or slide.
- **Subgraph borders follow their members** (grow around a dragged member,
  label centered on the top edge); a subgraph whose members all moved
  travels instead of stretching back to its layout origin; **dragging a
  subgraph moves all its members** as one undo step.

### Fixed

- Class, state and ER relations were never mapped to their DOM paths (the
  lookup climbed ancestors instead of descending), so their arrows could
  not follow; ER relationships and mindmap branches are mapped now, all
  per DOM occurrence (parallel-safe).
- Edge labels are matched by `data-id` where mermaid provides one and
  zipped against the *labelled* model edges otherwise (most families
  render a label group only for labelled edges).
- `borderAnchor` uses the slab method (the later of the two near-side
  plane entries); the earlier min-of-entries picked a point on an
  extended edge line for diagonal routes.

## [0.1.2] - 2026-12-20

Drag with connected-element follow — arrows follow dragged elements in
general, proven with real pointer input.

### Fixed

- **Edges follow dragged nodes**: render-time re-anchoring shifts every
  edge's start/end by its node's pin offset (mermaid draws edges to the
  dagre position, pins move nodes away from it), and the drag itself
  re-anchors model-based — the dragged end composes pin offset + live
  delta, the far end its own offset, both over the pure dagre path so
  consecutive drags never compound.
- **First drag of an unpinned node moves the node live** (pin wrap created
  on the fly). The wrap is marked `data-me-pin-wrap`; `buildGeom` never
  mistakes mermaid's own dagre translate for a pin offset anymore.
- **Self-loops** (`A --> A`): both path anchors ride the dragged node live
  and at render; headless congruence test added.
- **Edge labels follow** the midpoint rule — including labels whose
  position mermaid 13 puts on an inner `g` or none at all.
- **Parallel edges** (`A --> B` twice) each map to their own DOM path;
  previously the second instance silently dropped out of drag/hit mapping.
- **Cancelled drags commit nothing** and leave no DOM drift; the live
  selection rect and connect-source marker no longer double-count the pin
  offset; subgraph members land exactly where dropped (pins are
  root-space), and clicks inside a subgraph reach the member — group hit
  rects now sit below node/edge hit rects.

### Added

- **License/ban/source gate step**: `cargo deny check licenses bans
  sources` (policy in `deny.toml`, mirroring the MarkdownViewer reference's
  approved free/open list) now runs inside `npm run gate` and CI.
- `tools/ui-run.mjs dragtest`: 30 real-pointer checks (live follow
  mid-drag, commit, re-drag, self-loop, label, parallel, both-ends-pinned,
  cancel, ghost sync, overlay alignment, mapping completeness, subgraph
  member).

## [0.1.1] - 2026-12-20

The real-UI interaction campaign: every editing gesture verified with
actual pointer input against the built executable, bugs found on the way
fixed at the root.

### Fixed

- **Pin placement CTM ordering**: the svg is now sized from its viewBox
  *before* the pin screen-CTM math (`sizeSvgForGeom`), so pinned nodes sit
  exactly at their drop point at any zoom instead of drifting outside the
  visible pane.
- **Render-text pin strip**: pins are stripped from the text handed to
  mermaid (they remain in the document as official v13 `A@{ x, y }`
  syntax). Mermaid's own pin coordinate mapping disagreed with the
  editor's drop-point conversion and pushed nodes out of the pane.
- **Click selection for all families**: a plain click now selects
  nodes/edges in every visual-tier family (previously only flowchart, via
  the drag path), so the properties panel and delete work for sequence,
  class, state, ER, mindmap and pie.
- **`embedded-flowchart.mmd` fixture**: mermaid 13 rejects an
  embedded-diagram block whose id is also an edge endpoint (duplicate id);
  the fixture now demonstrates a standalone embedded block.
- **Build toolchain**: canonical UI-test target directory is
  `target-ui-test/` at the repo root (`--target-dir` resolves against the
  working directory, not the manifest directory — the previous exe path
  went stale unnoticed); `tools/ui-run.mjs` aligned.

### Added

- UI test phases (`tools/ui-run.mjs` + `tools/ui-drive.mjs`): `phase3`
  connect/drag/delete on flowchart, sequence and class; `deltest` cascade
  deletion; `renderall` renders all 38 fixture diagrams error-free in the
  real UI. Temporary instrumentation removed after verification.

## [0.1.0] - 2026-12-20

The working editor.

### Added

- Three toggleable panels (visual editor / rendered output / text) kept in
  sync both ways, with focus discipline.
- Tauri 2 shell: window, native dialogs, file IO, settings, clipboard,
  drag-and-drop, unsaved-changes guard owned Rust-side, one-file release
  build, no network capability declared.
- Engine: tolerant per-family parsers + deterministic serializers for
  flowchart, sequence, class, state, ER, mindmap and pie; verbatim
  round-trip for everything else; frontmatter + init directives preserved.
- Visual ops: palette add (13 flowchart shapes), connect per family,
  inline rename, cascading delete, edge/arrow styling, subgraph
  membership, sequence participants/messages/notes/autonumber, class
  members + relations, state transitions, ER entities/attributes/cards,
  mindmap children, pie slices.
- Manual layout: drag with live edge re-anchoring (path surgery),
  positions persisted as official mermaid v13 pins.
- Classical native menu bar (Tauri menu API), draggable element palette
  with collapsible categories, visible dot grid.
- Syntax-highlighted text pane with gutter, error marks and click-to-source
  via mermaid's `data-ast` mapping.
- Verification gate (build, typecheck, eslint, engine tests, rust fmt,
  clippy, build, tests) green end to end; 38-diagram fixture corpus.
