# AGENTS.md — MermaidEditor

## About this document

- **Kind:** repo-level convention contract.
- **Read by:** any agent working in this repository; **written by:** maintainers.
- **Related:** `README.md` (product + build), `ROADMAP.md` (the tracker).

## What this project is

**MermaidEditor** — an offline see-what-you-get desktop editor for Mermaid
diagrams (Tauri 2: Rust shell + OS webview; runtime declares **no network
capability**; all assets bundled). Scope line: the **visual editor generates
Mermaid**, the **text stays editable**, and the panels sync both ways.

Pin the exact mermaid version (`13.0.0`) — the AST and `data-ast` mapping it
exposes are experimental and may change in any release.

## Where the code lives

- `frontend/engine/` — pure TypeScript (no DOM, no Tauri): model, parsers,
  serializers, ops, path surgery, edge routing. Everything here is
  headless-testable; **any parser/serializer change must keep `npm test`
  green** (round-trip stability: `serialize(parse(serialize(t))) === serialize(t)`).
- `frontend/editor/` — DOM layer. The canvas applies pins via marked
  transform wraps and re-routes incident edges (`edges.ts`) between the
  moved boxes; sequence drags rewrite absolute coordinates (`seqdom.ts`).
  Keep it tolerant of mermaid DOM changes (adapters use `data-ast` first,
  label-text/order fallbacks second).
- `frontend/bridge/` — the only module allowed to import `@tauri-apps/*`
  (enforced by ESLint).
- `src-tauri/` — the only crate that talks to Tauri. Native dialogs, file IO,
  settings, clipboard, single instance (the first-party
  `tauri-plugin-single-instance`) with the launch-file hand-off. No registry
  writes, no network (file associations are owner-run scripts in `tools/`).

## Conventions

- **Established-library check (per feature).** Before hand-rolling UI or
  systems code, check for an established library — first-party framework
  APIs (Tauri menu/dialog/clipboard), then established OSS (base64 crate,
  CodeMirror 6 + the mermaid language-service packages, svg-pan-zoom,
  interact.js, lucide). Hand-rolled code needs a stated reason (bundle size,
  offline determinism, pinned experimental upstream).
- **Never kill a process the user may be using.** The TUI session itself may
  be titled "MermaidEditor" — never kill by window title, and never kill by
  name alone. A test instance may only be terminated when ALL hold:
  spawned with `Start-Process -PassThru` in this session ·
  `ProcessName -eq 'MermaidEditor'` ·
  executable path ends with `src-tauri\target\release\MermaidEditor.exe`.
  `tools/ui-run.mjs` complies: it stops only a stale instance it can prove
  is its own (listening on the test port 9223 **and** running that gate
  executable) and refuses to run if anything else holds the port. Its
  instance runs under its own identity (`MERMAID_EDITOR_INSTANCE=uitest`:
  separate single-instance key and settings directory), so the UI battery
  is safe while the user's own editor is open — it can neither hand that
  editor a file nor touch its settings. Never add a kill-by-name anywhere.
- **Rust:** `cargo fmt` + `cargo clippy -- -D warnings` are law.
- **TypeScript:** strict; `tsc --noEmit` and ESLint clean are part of the gate.
- **Engine purity:** never import DOM or Tauri types into `frontend/engine/`.
- **Serialization is deterministic** — same model in, same text out, always.
- **Layout pins stay in the text**: flowchart nodes use the official
  `A@{ x, y }` syntax; every other visual family uses plain mermaid comment
  lines (`%% me-pin key@{ x, y }`, `MeDoc.pins`). Never add editor-only
  directives — mermaid must keep rendering the text as-is.
- **Edge routing is pure math** (`frontend/engine/routing.ts`, tested);
  `frontend/editor/edges.ts` only applies routes to the DOM.
- **Templates are render-tested**: a New-diagram template that mermaid 13
  rejects fails the gate in `tests/templates.test.mjs`. Fix the keyword
  there, never in front of the user.
- **Render parity is law** (`tests/parity.test.mjs`): for every fixture and
  template, stock mermaid must draw the original text and the engine's
  round-trip text identically. A serializer change that alters the drawing
  - a dropped comment form, a reordered statement, a renamed token - fails
  the gate; never relax the comparison, fix the engine.
- **Arrows attach where they are named.** Text round-trips and identical
  markup do not prove an edge lands on its shape: a family's tests also
  measure the drawn geometry against the SHAPE'S DRAWN OUTLINE (its
  polygon/path/circle geometry - never just its bounding box, which a
  diamond corner passes while floating in space). Every edge's start
  touches the `from` shape's outline, its arrowhead tip touches the `to`
  shape's outline, and negative controls prove the oracle fails on
  displaced points (`tests/edgeattach.test.mjs` covers every palette
  shape from six directions; `tests/svggeo.mjs` is the shared outline
  sampler). Any transform that moves shapes or writes/rewires edges
  proves attachment in the same run that claims it. Routing for pinned
  flowcharts belongs to mermaid's own layout and renderer: vary node
  `x`/`y` pins and let `honourSides` + flowchart's `inset` draw routes,
  arrowheads and labels - never re-draw flowchart paths with DOM
  overrides at rest.
- **Every element is used** (`tests/elements.test.mjs`): a new element the
  editor offers (a shape, an arrow, a frame, a cardinality ...) gets a line
  in the matching `testdata/diagrams/elements-*.mmd` fixture and an
  assertion in the coverage test.
- **Names come from mermaid v13**: user-visible element names are mermaid's
  own (Shape / Semantic / Short names in `frontend/engine/shapes.ts`,
  diagram titles per the v13 docs navigation) - never invented labels.
- **Link forms come from mermaid's rule, not from a list.** The engine
  generates every link token (`<start><line><end>`, `flowchart.ts`) and
  `tests/links.test.mjs` checks each one against the renderer: modelled,
  numbered as mermaid numbers links, drawn identically. A hand-kept table
  fell behind it (23 of 40 combinations raw, two corrupted, and no fixture
  noticed). A new link form goes into the rule and the gate's table - never
  only into a fixture.
- **Verbatim is not structured.** A line the engine keeps as written passes
  render parity without proving anything about the model: the first
  quadrant parser read every axis statement as raw, and the gate stayed
  green until a test demanded that nothing in the corpus is left verbatim.
  A family's tests assert exactly that (a deliberately raw document says so
  by name), and where mermaid's drawing depends on statement order - a
  z-order, an id that is a statement ordinal - the model keeps that order
  instead of normalizing it.
- **A gate that cannot fail is not a gate.** The render-parity comparison
  once tested object identity (`signature(a) === signature(b)`), which is
  always false - every parity check had been running the loose fallback
  until a timeline probe compared two drawings that visibly differ and was
  told "identical". Comparison helpers get a negative control: a known
  different pair must report a difference, in the same run that asserts
  the real cases.
- Workflow/tracking is `ROADMAP.md` alone.

## The verification gate

`npm run gate` — steps: frontend build (also regenerates the About credits) ·
typecheck · ESLint · engine tests (incl. render parity, the link-form gate,
the quadrant-chart gate and element coverage) · `cargo fmt --check` ·
`cargo clippy -D warnings` · `cargo deny check licenses bans sources`
(the `deny.toml` policy) · `cargo build --release` · `cargo test` ·
About-credits freshness · package metadata (one version in `package.json`,
`package-lock.json`, `Cargo.toml`, `Cargo.lock` and `tauri.conf.json`, and
on Windows the built exe carries it). The gate exits non-zero unless
**every** step exits 0. A run that passes by suppressing diagnostics does
not count as done.

Real-pointer UI checks (`node tools/ui-run.mjs <phase>`) launch the built
exe themselves — never start test instances any other way, and never kill
by name (see the rule above).

## Releases

A version tag `vX.Y.Z` **is** a release: `.github/workflows/release.yml`
runs the gate on all three platforms and publishes the three executables
(portable one-file builds — Tauri bundling is off by design, there is no
installer) with the tagged commit's `CHANGELOG.md` section and SHA-256 sums.
Sequence: `node tools/version.mjs bump x.y.z` (moves every manifest and the
credits — never edit a version by hand) · document in `CHANGELOG.md` ·
gate green · commit, push · CI green · tag. `src-tauri/tauri.conf.json`
carries the version as a **literal** on purpose: the app is built by cargo
directly (no Tauri CLI in this project), and tauri-build writes the
executable's version resource only from that literal.

The publish job's shell steps are scripts under `tools/`
(`collect-release-assets.sh`, `release-notes.sh`), each tried locally
against a simulated artifact layout - with negative controls - before a tag
runs it: `actionlint` checks a workflow's syntax and wiring, not its shell.
The first tagged run moved an executable onto its own directory and failed
after a green gate.

## What "done" means

Done is a green gate plus the behavior demonstrated: for editor changes,
that means the engine tests for the touched families pass and the frontend
builds; for shell changes, cargo fmt/clippy/test pass. State what is *not*
done — honest scope is part of done.
