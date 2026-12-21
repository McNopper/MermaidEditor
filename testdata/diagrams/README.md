# Diagram test fixtures

One small, representative `.mmd` fixture per mermaid diagram type, covering all
types supported by the pinned **mermaid 13.0.0** (`frontend/` + this repo
target v13; AST and keywords are version-sensitive — see root `AGENTS.md`).

Every file here is validated by headless rendering through mermaid 13.0.0
(`mermaid.initialize({ startOnLoad: false })` + `mermaid.render(id, text)` in
Node) on every gate run — `tests/fixtures.test.mjs` renders each file, checks
it detects as a known type and round-trips stably through the engine. **All
48 files (36 families + 2 embedded documents + 10 element fixtures) render
OK.** Where a keyword has a `-beta` and a bare variant, the variant that
renders under 13.0.0 is used (bare `treeView`/`venn`/`wardley`/`railroad-ebnf`
are canonical in v13; `-beta` forms remain aliases).

Two more gates read this directory:

- **Render parity** (`tests/parity.test.mjs`): stock mermaid's drawing of the
  original text and of the engine's round-trip text must be identical for
  every file (structure only where mermaid itself jitters: cynefin
  boundaries, state layouts).
- **Element coverage** (`tests/elements.test.mjs`): every diagram type is
  used by a fixture, and the `elements-*.mmd` fixtures use every element the
  editor offers for the editable families.

## Element fixtures

One "every element" fixture per editable family, written in mermaid v13
syntax under its official names:

| File | Family | Uses every ... |
| --- | --- | --- |
| `elements-flowchart.mmd` | Flowchart | classic and named shape (15 + 38), link style, arrowhead on either end, longer link, edge label form, subgraph with direction, edge to a subgraph, `classDef`/`class`/`:::`/`style`/`linkStyle` |
| `elements-sequence.mmd` | Sequence Diagram | message arrow, participant/actor/alias, `box`, activation, frame (`alt`, `loop`, `par`, `opt`, `break`, `critical`, `rect`), note form, `autonumber`, link |
| `elements-class.mmd` | Class Diagram | relation kind, cardinality, member visibility, generics, `<<interface>>`, note, `namespace`, `classDef`, `class Name:::cls` (on its own and beside a members block), `style` |
| `elements-state.mmd` | State Diagram | start/end, described state, labeled and self transition, composite state, `<<fork>>`/`<<join>>`/`<<choice>>`, note, `classDef`, `class A,B cls`, `:::cls` on a transition end, `style` |
| `elements-er.mmd` | Entity Relationship Diagram | cardinality on both sides, identifying and non-identifying line, attribute type, PK/FK/UK, attribute comment, label |
| `elements-mindmap.mmd` | Mindmap | the seven v13 shapes (default, square, rounded, circle, cloud, bang, hexagon), nested branch |
| `elements-pie.mmd` | Pie Chart | `showData`, `title`, slices |
| `elements-quadrant.mmd` | Quadrant Chart | `title`, `accTitle`, `accDescr` (one line and a `{ … }` block), `x-axis`/`y-axis` (with an end label, without, arrow without an end), `quadrant-1`…`quadrant-4` (plain, quoted, markdown), point (plain, quoted, markdown), `:::class`, point styles `radius`/`color`/`stroke-color`/`stroke-width`, `classDef` |
| `elements-timeline.mmd` | Timeline | `title`, `accTitle`, `accDescr`, a period outside and inside `section`s, several events on a period (the ` : ` split), continuation events, a period without events, an event with a colon, labels as written (`v1.2`, `Q1'24`) |
| `elements-gantt.mmd` | Gantt | `title`, `dateFormat`/`axisFormat`/`excludes`/`todayMarker`/`tickInterval`, a task outside and inside `section`s, every task-data form (id, `after`, length only, `until`, `milestone`, `done`/`crit`/`active`), labels as written (`"Quoted task"`, `Build v1.2 (x)`) |
| `elements-block.mmd` | Block Diagram | every shape wrapper (Rectangle, Rounded Rectangle, Stadium, Framed Rectangle, Cylinder, Circle, Double Circle, Diamond, Hexagon, Flag, Bang, Cloud, Lean Right, Lean Left, Trapezoid Base Bottom, Trapezoid Base Top, Block Arrow), `columns`, a column span, both `space` forms, every link token (`-->`, `---`, `-.-`, `==>`, `--o`, `--x`, `<-->`) and the quoted edge label, a named composite (label, span) with a nested anonymous one, `classDef`/`class`/`style` |

mermaid 13.0.0 details these fixtures pinned down (the engine matches them):
composite states close with `}`; ER "one or more" on the right is `|{`
(`|}` is rejected); multi-word ER labels must be quoted; a `:::` class
attaches to a class's `class` line in class diagrams and to an edge's
source id in flowcharts. A class diagram attaches a class **only** as
`class Name:::cls` - its `class A,B cls` declares a junk class named
"A B cls" - while a state diagram's documented form is `class A,B cls`;
in a state diagram a bare `A:::big` line is a CLASS_NOT_APPLIED no-op
(mermaid warns and draws nothing for it). In a quadrant chart a
coordinate is `1`, `0` or `0.` and digits (`1.0` and `.5` are errors), an
axis needs its start label (`x-axis --> High` is an error), a repeated
`title`/`quadrant-N`/axis statement yields to the last one, and a point
outside 0…1 is left out with a warning.

A block diagram's grid is **declaration order**, not lines: mermaid's
lexer treats line breaks as blanks (blocks fill the grid in the order
they are first mentioned and wrap at `columns n`; absent or `auto` is one
row), and a repeat of an id merges into its block and takes no cell.
Labels are quoted - the quotes are grammar, and a label may not hold one.
The keywords fire only on mermaid's own boundaries: `class`/`style`/
`classDef` before blanks (`class["x"]` is a BLOCK named `class`, bare
`columns` is a block, `linkStyle`/`default`/`interpolate` are always
keywords), and a `class` id list is comma-**tight** (`class a , b x`
does not split - it makes `a` carry `b` and `x` as class names). A span
comes after the label and only on a statement's first block (`a["L"]:2`;
`a:2["L"]` is an error, and `a --> b:2` - a span past the first block -
is refused rather than written), an anonymous
composite takes no header edges (`block --> x` is an error), and a label
wins by being last and explicit (`a["One"]` ... `b --> a` still draws
"One").

## Files

| File                | Keyword               | Description |
| ------------------- | --------------------- | ----------- |
| `agentflow.mmd`     | `agentflow TB`        | Agent flow with input/task shapes and one edge. |
| `architecture.mmd`  | `architecture-beta`   | Cloud group with API and database services, one connection. |
| `block.mmd`         | `block-beta`          | Two-column block layout with four labeled blocks. |
| `c4component.mmd`   | `C4Component`         | API container with router and repository components. |
| `c4container.mmd`   | `C4Container`         | System boundary with web app and API containers. |
| `c4context.mmd`     | `C4Context`           | Person using a system with one relationship. |
| `c4deployment.mmd`  | `C4Deployment`        | Client and server deployment nodes holding containers. |
| `c4dynamic.mmd`     | `C4Dynamic`           | Ordered `RelIndex` calls from API to database. |
| `class.mmd`         | `classDiagram`        | `Vehicle` class with member and `Car` inheritance. |
| `cynefin.mmd`       | `cynefin`             | Clear and complex domains with one cross-domain link. |
| `er.mmd`            | `erDiagram`           | Customer-to-order relationship with attribute blocks. |
| `eventmodeling.mmd` | `eventmodeling`       | UI → command → event timeline (compact `tf` frames). |
| `flowchart.mmd`     | `flowchart TD`        | Decision flow with labeled branches to endpoints. |
| `gantt.mmd`         | `gantt`               | Two sections with chained and dated tasks. |
| `gitgraph.mmd`      | `gitGraph`            | Main branch with a `develop` branch and merge. |
| `ishikawa.mmd`      | `ishikawa`            | Fishbone: problem with Process and User cause branches. |
| `journey.mmd`       | `journey`             | User Journey with two sections and scored tasks. |
| `kanban.mmd`        | `kanban`              | Todo / in-progress / done columns with one card each. |
| `mindmap.mmd`       | `mindmap`             | Root node with idea and task sub-branches. |
| `packet.mmd`        | `packet-beta`         | 32-bit packet with source and destination fields. |
| `pie.mmd`           | `pie`                 | Three-slice share chart with a title. |
| `quadrant.mmd`      | `quadrantChart`       | Four quadrants with two plotted tasks. |
| `radar.mmd`         | `radar-beta`          | Two axes with one scored curve. |
| `railroad.mmd`      | `railroad-ebnf`       | EBNF grammar rule rendered as a railroad diagram. |
| `requirement.mmd`   | `requirementDiagram`  | Requirement block linked with `satisfies` to an element. |
| `sankey.mmd`        | `sankey-beta`         | CSV flows splitting income into spending and saving. |
| `sequence.mmd`      | `sequenceDiagram`     | Two participants, request/response, and a note. |
| `state.mmd`         | `stateDiagram-v2`     | On/off machine states with labeled transitions. |
| `timeline.mmd`      | `timeline`            | Three yearly milestones with a title. |
| `treemap.mmd`       | `treemap-beta`        | Root split into two weighted leaves. |
| `treeview.mmd`      | `treeView`            | Indented directory tree with folders and files. |
| `usecase.mmd`       | `usecase`             | Actor associated with one use case. |
| `venn.mmd`          | `venn`                | Two sets with a labeled intersection. |
| `wardley.mmd`       | `wardley`             | Tea-shop value chain with anchor and dependency links. |
| `xychart.mmd`       | `xychart-beta`        | Bar and line series over a three-month x-axis. |
| `zenuml.mmd`        | `zenuml`              | Minimal two-party message exchange. |

## Known failures

None - all 48 files render with mermaid 13.0.0 as committed.

## Maintenance

- Keep each fixture small (a few elements, one representative label); these
  feed editor tests and visual checks (`node tools/ui-run.mjs renderall`
  renders the whole corpus in the real UI), not showcase demos.
- When bumping the mermaid pin, the gate re-renders every fixture
  headlessly; fix keyword or syntax changes here, never in front of the
  user.
- Diagram keywords are detected by the engine registry
  (`frontend/engine/registry.ts`); adding a new diagram type means a fixture
  here plus a registry entry.

## Embedded diagrams (multi-diagram documents)

| File | Host keyword | Description |
| --- | --- | --- |
| `embedded-flowchart.mmd` | `flowchart LR` | Flowchart hosting an embedded `sequenceDiagram` block (`mermaid <id> { ... }`) |
| `embedded-state.mmd` | `stateDiagram` | State Diagram hosting an embedded flowchart block |

Embedded blocks are captured verbatim by the flowchart/state parsers: the
host stays structured (canvas ops on outer nodes work), the inner diagram
never leaks into the host model.

mermaid 13.0.0 rejects an embedded block whose id is also an edge endpoint
(`Duplicate id`), so the embedded block in `embedded-flowchart.mmd` stands
alone — connect the surrounding nodes, not the block.
