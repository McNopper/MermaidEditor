# Changelog

All notable changes to MermaidEditor, newest first. Versions follow
[Semantic Versioning](https://semver.org/); each release is a portable
one-file build per platform (`npx tauri build`, no installer).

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
