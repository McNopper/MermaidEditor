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

## v0.2 — layout quality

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
