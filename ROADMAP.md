# ROADMAP — MermaidEditor

The tracker for decided work. Done lines carry the evidence (gate run,
tests). No ticket store. **Current release: v0.1.13** - every checked line
below is in the shipped build; unchecked lines are open.

## v0.1.0 — the working editor

- [x] Tauri 2 shell: window, native dialogs, file IO, settings, clipboard,
      drag-and-drop, unsaved-changes guard, one-file release build
- [x] Three toggleable panels: visual editor / rendered output / text
- [x] Bidirectional sync with focus discipline (text drives render; visual
      ops regenerate text; no focus stealing)
- [x] Syntax-highlighted text pane with gutter, error line, selection line
- [x] Mermaid 13 rendering (strict security, offline bundled); structured
      `MermaidError` line/column in the error overlay
- [x] Engine: tolerant per-family parsers + deterministic serializers for
      flowchart / sequence / class / state / ER / mindmap / pie; verbatim
      round-trip for everything else; frontmatter + init directives preserved
- [x] Visual ops: add node (13 shapes), add subgraph, connect (per family),
      rename (inline), delete (cascading), edge/arrow styling, subgraph
      membership, sequence participants/messages/notes/autonumber, class
      members + relations, state transitions, ER entities/attributes/cards,
      mindmap children, pie slices
- [x] Manual layout: drag with live edge re-anchoring; positions persisted
      as official mermaid v13 pins (`A@{ x, y }`) — the mechanism grew
      through v0.1.2 (follow), v0.1.3 (re-routing, every family) and
      v0.1.4 (Auto layout, align/distribute)
- [x] Templates for every mermaid 13 family, headless render-tested in the
      gate; `data-ast` click-to-source mapping; .md fence import/export;
      SVG/PNG/text export
- [x] Verification gate green end to end
- [x] Classical **native** menu bar (established Tauri menu API — File /
      Edit / View / Diagram / Help with fresh checkmarks on every open)
- [x] Draggable element palette (drag chips onto the canvas; the drop point
      pins new flowchart nodes), visible minor/major dot grid
- [x] Close handling owned Rust-side (dirty flag in the shell,
      `prevent_close` + in-page confirm, explicit close) — verified via
      WM_CLOSE automation (clean close) after the initial JS-only approach
      proved unreliable
- [x] Established-library cross-check adopted as a convention (AGENTS.md):
      native menus replaced the hand-rolled HTML menubar; `base64` crate
      fixed PNG export writing text instead of bytes; the remaining
      candidates are tracked in v0.4 (CodeMirror text pane, lucide icons,
      svg-pan-zoom / interact.js evaluation)

## v0.1.1 — real-UI interaction campaign

- [x] Editing verified with real CDP pointer input on the visual-tier core
      families: flowchart / sequence / class — drag-with-pin, connect,
      delete (node, edge, cascade) — `tools/ui-run.mjs phase3` 29/29,
      `deltest` green, `renderall` 38/38 fixtures render error-free in the
      UI, `phase1` 13/13, full gate PASS
- [x] Campaign bug fixes: pin placement now sizes the svg from its viewBox
      *before* the pin screen-CTM math (`sizeSvgForGeom`); pins are stripped
      from the render text (mermaid's native `@{x,y}` mapping disagreed with
      the drop-point conversion and pushed nodes outside the pane); a plain
      click selects nodes/edges in non-draggable families (sequence, class,
      …) so properties/delete work there; temp `__meLog` instrumentation
      removed after verification
- [x] `embedded-flowchart.mmd` fixture rewritten: mermaid 13 rejects an
      embedded-diagram block whose id is also an edge endpoint (duplicate
      id) — the block stands alone
- [x] Toolchain: canonical UI-test exe is the gate's own
      `src-tauri/target/release/MermaidEditor.exe` (`tools/ui-run.mjs`
      launches it directly; the earlier separate `target-ui-test` tree went
      stale unnoticed — one build, one artifact)

## v0.1.2 — drag with connected-element follow

> Mechanism note: this release re-anchored the auto-layout path (path
> surgery). v0.1.3 replaced that with real re-routing between the moved
> boxes (`engine/routing.ts`); the entries below are the delivery log.

- [x] Arrows follow dragged elements, in general: render-time edge
      re-anchoring (`applyPinOffsetsToEdges` — mermaid draws edges to the
      dagre position, pins move nodes; each edge anchor now shifts by its
      node's pin offset), and model-based live anchoring during drag (every
      `model.edges` entry with from/to === the dragged key; dragged end
      composes pin offset + live delta, far end its own offset — over the
      pure dagre `baseD`, so consecutive drags never compound)
- [x] First drag of an unpinned node moves the node live (pin wrap created
      on the fly, marked `data-me-pin-wrap` — `buildGeom` never mistakes
      mermaid's own dagre translate for a pin offset anymore)
- [x] Self-loops (`A --> A`): both path anchors ride the dragged node live
      and at render; congruence covered headless in `tests/engine.test.mjs`
- [x] Edge labels follow (midpoint rule; label base discovered even when
      mermaid 13 puts the position transform on an inner `g` or none at all)
- [x] Parallel edges (`A --> B` twice) each map to their own DOM path
      (per-occurrence consumption in `mapEntities`; previously the
      second instance silently dropped out of drag/hit mapping and broke the
      label zip)
- [x] Cancelled drag commits nothing and leaves no DOM drift; live
      selection rect and connect-source marker no longer double-count the
      pin offset (`bbox` is pin-inclusive)
- [x] Proven: new `tools/ui-run.mjs dragtest` — 30/30 checks with real CDP
      pointer input (live follow mid-drag, commit, re-drag, self-loop,
      label, parallel, both-ends-pinned, cancel, ghost sync, overlay
      alignment, mapping completeness, subgraph member); phase1/phase3/
      deltest green; renderall 38/38; full gate PASS

## v0.1.3 — drag everywhere, real routing

- [x] Drag for class/state/ER entities, mindmap nodes and sequence
      participants (horizontal); positions persist as comment lines
      `%% me-pin key@{ x, y }` (engine: `MeDoc.pins`, extracted at parse,
      re-emitted sorted, pruned with deletes; `setPinComment` op)
- [x] Edge routing to moved nodes (`engine/routing.ts` + `editor/edges.ts`):
      border anchors along the center line, mermaid-style cubics, lane
      offsets for parallel edges; arrowhead/cardinality markers translate +
      rotate; labels on the curve midpoint — flowchart, class, state, ER,
      mindmap. Untouched edges keep mermaid's own route
- [x] Sequence participant drags move lifeline dependents (message ends,
      labels, arrowheads, sequence numbers; notes stretch/slide) live and
      after reload
- [x] Subgraph borders follow members; a fully moved subgraph travels;
      dragging a subgraph moves all members as one undo step
- [x] Adapter mapping holes closed: class/state/ER relations and mindmap
      branches mapped per DOM occurrence; labels matched by `data-id` or
      zipped against the labelled edges
- [x] Proven: `tools/ui-run.mjs dragtest2` (class, state, ER, mindmap,
      sequence, cluster follow, group drag incl. reload and undo);
      dragtest 30/30; full UI battery green; gate PASS (194 engine tests)

## v0.1.4 — layout tools and history

- [x] Auto layout button + menu entry (`clearPins` op: official and comment
      pins in one undo step, then fit to content)
- [x] Unified history: text edits are undo steps (typing bursts coalesce),
      Ctrl+Z/Y routed through the app history everywhere
- [x] Multi-selection (shift+click, Ctrl+A), multi-drag, multi-delete as
      one undo step; align and distribute in the Diagram menu
- [x] Snap to grid (View menu, persisted in settings)
- [x] Fixture corpus render check confirmed in the gate
      (`tests/fixtures.test.mjs` renders every fixture headlessly); guard
      test that `%% me-pin` comments never break mermaid rendering
- [x] Proven: `tools/ui-run.mjs edittest` (25 checks); full UI battery
      green; gate PASS (202 engine tests)

## v0.1.5 — mermaid v13 fidelity

- [x] Pin-aware layout plugin (`engine/pinlayout.ts` +
      `editor/pinlayoutPlugin.ts`): stock engine + pin placement, edge
      re-routing, marker rotation, labels, subgraph growth and viewBox at
      layout time; mermaid's own layout ignores pins (LAYOUT_PIN_IGNORED),
      proven through real mermaid in `tests/pinlayout.test.mjs`
- [x] All official named shapes lossless; official Shape / Semantic /
      Short names from one table (`engine/shapes.ts`); diagram titles per
      the v13 docs navigation
- [x] Element fixtures per editable family + `tests/elements.test.mjs`
      (every element of every diagram is used)
- [x] Render-parity gate `tests/parity.test.mjs` + canvas/output parity in
      `renderall`
- [x] Fifteen engine/parser fixes found by the parity gate (see CHANGELOG)
- [x] Palette: single-line chips, collapsible (toolbar + View menu)
- [x] Proven: 365 headless tests, full UI battery green, gate PASS

## v0.2 — layout quality

- [x] Validated diagram fixture corpus (`testdata/diagrams/`, one file per
      mermaid 13 family, render-checked) wired into the gate
- [x] Pin-aware layout plugin (v0.1.5): the editor's layout honours pins
      and routes edges to the moved boxes; edge avoidance between
      re-routed edges added in v0.1.6 (orthogonal detours around nodes,
      live and in the layout); label-collision refinement added in v0.1.7
      (`placeLabel`: a label keeps its route's midpoint when clear, else
      the nearest clear point on its route, else beside it - applied by
      the canvas router and the layout plugin alike; `labeltest`). Also
      v0.1.7: the link-form gate (`tests/links.test.mjs`) - every link
      form mermaid documents is modelled in mermaid's own numbering
      (`linkStyle` order) and drawn identically; it replaced a hand-kept
      token table behind which 23 of 40 start/end combinations were raw
      and two were corrupted (`<-.->`, `<==>`, and the open link `A --- B`
      came back invalid)
- [x] Drag for state/class/ER entities and mindmap nodes (v0.1.3, plus
      sequence participants)
- [x] Subgraph geometry follows moved members; movable groups (v0.1.3)
- [x] Undo for text-pane edits that interleave with visual ops (v0.1.4)
- [x] Align/distribute tools; grid snap (v0.1.4)

## v0.3 — editing depth

- [ ] Group-relative pins - deferred on evidence (v0.1.7 review). mermaid's
      own spec (v13 `layout-tala.md`, D791) reads a pin inside a subgraph
      relative to it: "the subgraph's top-left corner, plus 60 px of
      padding, plus the pin". But it applies to `layout: tala` only, that
      package "is not published yet" ("ships once its licence is settled"),
      the same document says the corner reading "may change to the centre
      of the box before beta, so do not rely on it for long" (D784), and no
      other engine places pins - so there is no renderer to verify parity
      against. This editor keeps the settled parts (pin = top-left corner,
      pinned nodes keep their positions relative to each other) and reads
      every pin as an absolute diagram coordinate, inside subgraphs too,
      growing a subgraph around moved members. Revisit when TALA ships and
      its pin reading is final: then make the pin of a node inside a
      subgraph relative when writing (drag commit) and placing (layout
      post-pass), and prove it against TALA itself
- [ ] Node resizing - not available in the renderer (v0.1.7 probe): mermaid
      13.0.0 ignores a size in the node metadata (`w`, `h`, `width`,
      `height`, alone or next to a pin: the node keeps its label-driven
      box); sizes come from the label text. Resizing would mean drawing
      something mermaid does not, which breaks render parity. Revisit only
      if a mermaid release adds a node size
- [x] Quadrant charts (v0.1.8): a structured model that is mermaid's
      statement list, in document order - the order is part of the drawing
      (the first-declared point is on top, the title's `data-ast` id is its
      statement ordinal); a repeated `title`, `quadrant-N` or axis
      statement yields to the last one, as in mermaid. A drag writes the
      chart's own coordinates (no editor pin), clamped to 0…1 and spelled
      the only way mermaid's lexer accepts; points are hit by `data-ast`,
      same-named ones told apart, the labels by `data-id`, hit by their
      text so the plot stays free to pan; point styles are validated by the
      engine (mermaid rejects the whole diagram over `color: red`);
      Diagram ▸ Labels and axes edits the chart's text. `classDef`s and a
      point's `:::class` are kept and written back unchanged, but not yet
      edited from the panel. Proven through
      stock mermaid (`tests/quadrant.test.mjs`: 25 documents draw
      identically, markup and warning set included, with nothing left
      verbatim; the coordinate math equals mermaid's own layout) and with
      real pointer input (`quadtest`, 79 checks)
- [x] Timelines (v0.1.10): a structured model that is mermaid's statement
      order (its `per:N`/`ev:N.M`/`sec:N` numbering is the drawing), a
      period, its events, the sections and the title selectable and
      editable (palette: Period, Event, Section), labels written in each
      statement's own form with the grammar's ` : ` split refused rather
      than corrupted. Proven through stock mermaid (`tests/timeline.test.mjs`,
      19 checks: the corpus draws identically with nothing verbatim) and
      with real pointer input (`timelinetest`, 29 checks). A probe of the
      comparison helper caught its exact branch as dead code - see the
      "a gate that cannot fail is not a gate" note in AGENTS.md
- [x] Gantt basics (v0.1.11): the statements keep mermaid's order (its
      `task<N>` numbering is the drawing), task data kept as written, what
      mermaid splits unusually (`;`) kept verbatim (`tests/gantt.test.mjs`,
      13 checks), and the editor layer with it - palette Task/Section
      chips, canvas mapping by the `t:<id>` tags the tags give (never by
      position: the bars are drawn date-sorted), task/section/title
      panels, `elements-gantt.mmd`, and `gantttest` (24 checks)
- [x] Structured block diagrams: a grid model with **cell moves**, not
      pins. Block diagrams are the closest to a flowchart (labelled
      blocks, arrows, composites; the renderer tags both `block:<id>` and
      `edge:<a>-><b>`), but they place everything on an author-controlled
      grid (`columns`, column spans, `space`) and label edges only in
      quotes (`A-- "x" -->B`). mermaid's lexer treats line breaks as
      blanks - the grid fills in declaration order - so a drag moves the
      statement that declares the block; a chain splits at it (its links
      follow as their own statements, no edge lost or invented) and a
      block beside its own statement's blocks leaves the order standing.
      Blocks (label, mermaid's own shape wrapper, span), links (quoted
      label, link token), composites and spaces edit from the panel;
      palette chips for every shape and the special blocks; connect by
      drag. Proven through stock mermaid (`tests/block.test.mjs`, 16
      checks: the corpus draws identically with nothing verbatim) and
      with real pointer input (`blocktest`, 31 checks), `elements-block.mmd`
      covering every element
- [x] Sequence frames (loop/alt/par/opt/break/critical/rect) as
      structured, editable items (v0.1.6): palette chips, label-box
      selection, condition editing, messages/notes added into frames,
      delete with contents; plus the complete mermaid v13 arrow table
      (18 forms), activation shortcuts and central connections as
      structured message properties, and sequence messages selectable on
      the canvas
- [x] Styling panel (v0.1.7, flowcharts): a node's own `style` and its
      classes in the properties panel; Diagram ▸ Styles and classes lists
      the `classDef`s (add, rename with members following, restyle,
      delete) - names kept safe for mermaid's lexer, refused edits restore
      the field; proven through stock mermaid and `styletest`. Edges
      followed (v0.1.8): a link's own `linkStyle` from the properties
      panel, structured per edge and written with the edge's number in
      mermaid's link order - the numbering the link-form gate keeps true
- [x] Styling panel for class and state diagrams (v0.1.9): Diagram ▸
      Styles and classes works there now, and a class's/state's own
      properties gained Style and Classes toggles. Each family writes its
      own attachment form (`class Name:::cls` in a class diagram -
      mermaid's flowchart-style `class A,B cls` declares a junk class named
      "A B cls" there; `class A,B cls` in a state diagram), a state's
      `:::cls` on a transition end is read as an attachment, and what
      mermaid rejects or ignores stays as written (`class A big` in a class
      diagram, a bare `A:::big` line in a state diagram). Proven through
      stock mermaid (parity for the extended elements fixtures) and with
      real pointer input (`styletest`)
- [x] Multi-document tabs: every open document owns its state (text,
      model, undo/redo history, dirty flag, selection), captured on tab
      switch and restored on return; New/Open fill a pristine tab or add
      one (never a discard prompt - no document is lost to open another),
      an open file switches to its tab, closing resolves its unsaved
      changes and the window close resolves every dirty tab. `+` opens
      the New menu, `Ctrl+W` closes; `tabtest` drives it with real
      pointer input

## v0.4 — polish

- [x] CodeMirror 6 text pane via `@mermaid-js/language-service-codemirror`
      (live diagnostics/autocomplete for all installed grammars) -
      adopted with exact versions pinned (`@mermaid-js/*` 13.0.0 beside
      the pinned engine, `@lezer/lr` at the 1.4.2 its tokenizers are
      tested against); the hand-rolled highlighter it replaces is gone,
      undo/redo stay the app's history (the pane consumes Mod-z/y first),
      and the pane's API is unchanged - the UI battery drives it through
      the same text edits as before
- [x] Established-library evaluations (v0.1.7) - measured, then decided:
      **lucide adopted** for the chrome icons (15 icons, +7.9 KB bundled
      offline); the palette's shape chips show mermaid's own drawing of the
      shape (one render, 38 thumbnails) - no icon set has mermaid's shapes;
      **svg-pan-zoom (29.8 KB minified) and interact.js (98.2 KB minified)
      not adopted**: the in-house pan/zoom is a wrapper transform the pin
      arithmetic depends on, and the drag path is live edge re-routing,
      pins, snap, multi-select and group travel (real-pointer tested), not
      pointer plumbing a library could take over
- [x] Single-instance launch (v0.1.7): the first-party
      `tauri-plugin-single-instance`. A file named on the command line
      opens at boot (a relative one against the launching directory); a
      second launch raises the running window and hands over its file
      instead of starting another editor (`launchtest`, real second
      process). File associations stay owner-run and outside the app:
      Windows scripts `tools\register-file-association.ps1` /
      `unregister-file-association.ps1` (current user only, validated with
      `-WhatIf`; the app never writes the registry). The UI battery runs
      under its own instance identity (`MERMAID_EDITOR_INSTANCE`: separate
      single-instance key and settings directory) and its runner no longer
      kills by name
- [x] File associations for Linux and macOS (v0.1.9, owner-run scripts
      like the Windows ones, each with a dry run and an undo): Linux writes
      a `.desktop` entry plus the IANA-registered type
      `application/vnd.mermaid` (registered 2023-09-18; extensions `.mmd`,
      `.mermaid`) under `~/.local`; macOS builds a minimal
      `MermaidEditor.app` around the portable executable - macOS opens
      documents through app bundles - declaring the registration's own UTI
      (`org.js.mermaid`, conforming to `public.utf8-plain-text`) and
      registering it with Launch Services. Both scripts are tried in Git
      Bash against a sandboxed `$HOME` (with negative controls and an XML
      parse of what they write); the macOS script's lsregister path is
      documented but not run here
- [x] Packaging gate (v0.1.7): the executable's version resource is part
      of the gate (it had stayed at the first release's 0.1.0) - step 11
      checks one version across all five manifests and the built exe;
      `tools/version.mjs` bumps them together; `release.yml` makes a
      version tag a release: the same gate on three platforms, then the
      three executables published with SHA-256 sums. Portable one-file
      builds stay the deliverable - no installer (`bundle.active` false)

## v0.1.13 - arrow connection and connect gestures

Owner request: "Imrove the detailed graphical editing features, that e.g.
arrows are correctly connected." Shipped in `v0.1.13` (`CHANGELOG.md`
`[0.1.13]`, gated locally and in CI on the three platforms).

- [x] Arrow tips land outside their target's border, never buried under
      its fill: measured base path-to-border clearance (Euclidean distance
      on the un-wrapped auto-layout box, capped at 24 so shallow tangents
      never push anchors 40px away) is passed as `startGap`/`endGap` to
      `routeEdge` and `detourRoute`, pulling path ends out along the side
      normal while markers ride their base offset from the path end
- [x] Parallel lanes stay on box borders on the canvas AND in the layout
      plugin (`routeEdge`, `detourRoute`, `pinlayout.ts`): side-tangent
      slide clamped inside the side's span (`slideOnSide`), plus even
      compression by `laneMax` (`laneStepFor`) so narrow sides spread
      lanes instead of piling arrowheads onto one clamped point; slide
      uses `lane * step` directly (no `perp` projection shrinking diagonal
      lanes on horizontal sides)
- [x] Self-loops translate congruently with their node (`translatePathD`
      + absolute arc endpoint normalization in `pathsurgery.ts`;
      `applyShift` uses whole-path translation for equal deltas)
- [x] Block diagram links carry model `from`/`to` on the canvas
      (`modelEdgeEnds` block branch), so live cell drags re-route incident
      arrows instead of leaving them frozen behind
- [x] Connect by drag with live rubber-band arrow preview and hover
      target highlight, plus empty-drop cancel, `Esc` mid-drag cancel,
      and unchanged click-A-then-click-B (`beginConnectGesture`); pure
      routing math stays in `engine/routing.ts`, DOM application in
      `editor/edges.ts`, no new dependency (extends the in-house gesture
      and overlay layer decided in v0.1.7's library evaluation)
- [x] Further found issues fixed first (owner: "if you found issues, fix
      them first"):
      - connect-source ring disappearing on `drawSelection` / re-render
        while `connectFrom` stayed armed (invisible source) - both paths
        re-draw via `drawConnectSourceRing()`, `pointer-events: none`,
        stale `connectFrom` cleared when source node vanished
      - `H`/`V` path surgery emitting invalid `H x y` pairs and reusing
        stale `cx`/`cy` - normalized to absolute single-point `L` segments
      - UI phases exiting 0 on FAIL (`process.exit(0)` in every phase) -
        `exitPhase()` exits 1 on any failed check AND `ui-run.mjs` tees and
        captures driver output, failing on `FAIL  ` lines too via pure
        `tools/ui-verdict.mjs` (negative controls in `tests/uigate.test.mjs`)
      - `ui-run.mjs` `.webview2-data` EPERM races - wipe AFTER stale
        port-9223 test instance stop with `maxRetries`/`retryDelay`, and
        `stopOwnChild()` awaits our own spawned child's close (never by
        name/title) before `ui-run.mjs` exits
- [x] Proven: `npm run gate` PASS (all 11 steps, counted-clean lint and
      typecheck, 592 headless tests pass / 0 fail including attachment
      oracles, per-branch negative controls and `uigate.test.mjs`; 4000-case
      random-box fuzz probe during development gave arrow tips exactly
      4.0px outside target borders). Real-pointer UI legs (isolated
      `uitest` instance via `tools/ui-run.mjs`, run STRICTLY back-to-back
      with zero sleeps and zero retries, asserting each runner exit code
      directly): new `arrowtest` 39/39 exit 0, `dragtest` 34/0 exit 0,
      `dragtest2` 35/0 exit 0, `labeltest` 11/0 exit 0, `blocktest` 34/0
      exit 0, `phase3` 29/0 exit 0, `edittest` 58/0 exit 0, `deltest` 10/0
      exit 0, `renderall` exit 0 (every fixture renders and canvas matches
      stock mermaid over >2000 compared tags); port 9223 clean afterwards.
      Negative control on the runner itself: `ui-run.mjs
      nonexistent-phase-negative-control` exited `5` and cleaned up its
      own instance. Two older assertions that had enshrined off-border
      lane anchors (`y = -5` on a `0..30` box, `y = 82` on a `90..110`
      side) were updated to assert on-border placement.
- [ ] Open follow-up (not in v0.1.13): arrow-endpoint re-targeting of an
      existing edge by dragging its head to another box (connect creates
      new edges; re-targeting is still a delete + new connect)

## Unreleased - shape-true connections and endpoint manipulation

Owner feedback on v0.1.13: "depending on the shape, that the arrow connects... a connection is always to the shape or to be precise, how the mermaid renderer would do it... mermaid v13 has exact layouting... we are just variating these x and y values. the rest should come automatically."

- [x] Shape-true pinned flowchart connections via mermaid's own layout:
      pins vary node `x`/`y` (`A@{ x, y }`); `layered` + mermaid's
      `honourSides` side router + flowchart's own renderer (`inset` onto
      shape outlines, `drawEdgeRoute` curves, mermaid marker tips and
      labels) draw everything; committed flowchart edges are never
      re-drawn by DOM overrides
- [x] Endpoint manipulation: handles on selected flowchart arrows; drag
      a handle to another shape (native link rewrite `rewireEdge`), a
      chosen side and position along that side (`%% me-port` mermaid
      comments, `setPortPin` op, plus Source/Target side selectors in the
      link properties panel); connections always attach to a shape
- [x] Tested against every shape: all 38 palette shapes x 6 placements
      measured against the drawn shape outlines (never bounding boxes)
      in `tests/edgeattach.test.mjs` with negative controls, and real
      pointer drags in the `edgeattach` UI phase
