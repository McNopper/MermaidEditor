# ROADMAP — MermaidEditor

The tracker for decided work. Done lines carry the evidence (gate run,
tests). No ticket store.

## v0.1.0 — the working editor (this release)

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
- [x] Manual layout: drag with live edge re-anchoring (path surgery);
      positions persisted as official mermaid v13 pins (`A@{ x, y }`)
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
      fixed PNG export writing text instead of bytes; further candidates
      (svg-pan-zoom, interact.js, lucide, CodeMirror + language-service)
      tracked below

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
- [x] Toolchain: canonical UI-test target dir is `target-ui-test/` at the
      repo root (`--target-dir` resolves against the CWD, not the manifest
      dir — the old `src-tauri\target-ui-test` exe went stale unnoticed);
      `ui-run.mjs` default exe path aligned

## v0.1.2 — drag with connected-element follow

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
- [x] Proven: new `tools/ui-run.mjs dragtest` — 24/24 checks with real CDP
      pointer input (live follow mid-drag, commit, re-drag, self-loop,
      label, parallel, both-ends-pinned, cancel, ghost sync, overlay
      alignment, mapping completeness); phase1/phase3/deltest green;
      renderall 38/38; full gate PASS

## v0.2 — layout quality

- [ ] Validated diagram fixture corpus (`testdata/diagrams/`, one file per
      mermaid 13 family, render-checked) wired into the gate
- [ ] Pin-aware layout plugin implementing mermaid 13's `LayoutEngine`
      contract (`supports: ['pin']`): hand pinned nodes' centers + routes to
      mermaid so edges route *properly* around manual positions
- [ ] Group-relative pins (spec-conform `tala.pins` semantics)
- [ ] Drag for state/class/ER entities and mindmap nodes
- [ ] Subgraph geometry follows moved members (or movable groups)
- [ ] Undo for text-pane edits that interleave with visual ops
- [ ] Align/distribute tools; grid snap

## v0.3 — editing depth

- [ ] Structured models for more families (timeline, gantt basics, quadrant,
      block) with palette ops
- [ ] Sequence frames (loop/alt/par) as structured, editable items
- [ ] Styling panel (classDef/style/`:::` classes) for tier-visual families
- [ ] Node resizing where the renderer supports it
- [ ] Multi-document tabs

## v0.4 — polish

- [ ] CodeMirror 6 text pane via `@mermaid-js/language-service-codemirror`
      (live diagnostics/autocomplete for all 33 grammars) — experimental
      upstream APIs; pin exact versions
- [ ] Single-instance launch and OS file associations (owner-run registration
      scripts, never by the running app)
- [ ] Packaging gate per platform (`tauri build` artifacts)
