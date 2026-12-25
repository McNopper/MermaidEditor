// Engine model types — pure TypeScript, no DOM, no Tauri. The engine is the
// editing brain of the WYSIWYG loop: text in -> MeDoc -> ops -> text out.

export interface Pt {
  x: number;
  y: number;
}

export type DiagramType =
  | "flowchart"
  | "sequence"
  | "class"
  | "state"
  | "er"
  | "mindmap"
  | "pie"
  | "gantt"
  | "timeline"
  | "gitgraph"
  | "quadrant"
  | "journey"
  | "kanban"
  | "block"
  | "architecture"
  | "c4"
  | "sankey"
  | "xychart"
  | "radar"
  | "treemap"
  | "requirement"
  | "packet"
  | "zenuml"
  | "usecase"
  | "agentflow"
  | "cynefin"
  | "eventmodeling"
  | "ishikawa"
  | "railroad"
  | "treeview"
  | "venn"
  | "wardley"
  | "generic";

/** visual = structured model + canvas ops; preview = live-render, text edits only. */
export type EditTier = "visual" | "preview";

// ---------------------------------------------------------------- flowchart

export type FcShape =
  | "square"
  | "round"
  | "stadium"
  | "diamond"
  | "circle"
  | "dblcircle"
  | "hexagon"
  | "cylinder"
  | "subroutine"
  | "flag"
  | "parallelogram"
  | "parallelogramAlt"
  | "trapezoid"
  | "trapezoidAlt"
  | "text"
  /** Any other official v13 named shape (`@{ shape: doc }`), carried
   *  losslessly with its Short Name - see shapes.ts. */
  | `named:${string}`;

export type FcHead = "arrow" | "open" | "circle" | "cross";
export type FcLine = "solid" | "dotted" | "thick";

export interface FcNode {
  id: string;
  label: string;
  shape: FcShape;
  group: string | null;
  classes: string[];
  styleText: string | null;
  /**
   * Manual-layout pin: the node's top-left corner in diagram coordinates,
   * mermaid v13 official syntax `A@{ x: 40, y: 120 }` (absolute; group-
   * relative pins are a roadmap item). Null = laid out by the engine.
   */
  pin: Pt | null;
  srcLine: number;
}

export interface FcEdge {
  /** Internal stable key (E1, E2, ...), never serialized as such. */
  id: string;
  from: string;
  to: string;
  label: string | null;
  head: FcHead;
  /** True when the line carries a start-side head (o/x, or an arrowhead
   *  written as the leading `<` of `<-->`), on every line style
   *  (`o-.->`, `<==>`, `x---`). */
  headStart: boolean;
  /** Which start-side head symbol; null when headStart is false or the
   *  start head is an arrowhead. */
  headStartSym: "o" | "x" | null;
  line: FcLine;
  /** Ranks the link spans (`----->` is longer than `-->`); 1 when absent. */
  minLen?: number;
  invisible: boolean;
  /** The link's own `linkStyle <n> <styles>` statement (null: none). It is
   *  written with the edge's number in mermaid's link order, so it follows
   *  the edge through deletes and reorders. */
  styleText: string | null;
  srcLine: number;
}

export interface FcGroup {
  id: string;
  label: string;
  direction: string | null;
  parent: string | null;
  srcLine: number;
}

/** A `classDef` (flowchart, class and state diagrams): the styles as
 *  written on the statement. mermaid drops an individual bad property with
 *  a warning rather than failing, so the text is kept as written. */
export interface StyleDef {
  name: string;
  styleText: string;
  srcLine: number;
}

export interface FlowchartModel {
  kind: "flowchart";
  direction: string;
  nodes: FcNode[];
  edges: FcEdge[];
  groups: FcGroup[];
  classDefs: StyleDef[];
  /** `linkStyle default <styles>` (null: none). */
  defaultLinkStyle: string | null;
  /** Verbatim lines we do not structure (click, ...). `linkStyle` lines
   *  land here only when the document has a verbatim line that might be a
   *  link - then their numbers cannot be trusted. */
  extras: string[];
}

// ---------------------------------------------------------------- sequence

export interface SeqParticipant {
  id: string;
  label: string;
  actor: boolean;
  /** The `box ...` grouping the participant was declared in (the header
   *  text after `box`), or null outside every box. */
  box: string | null;
  srcLine: number;
}

/**
 * Every sequence arrow mermaid v13 accepts, by engine kind. Names follow
 * the docs' arrow table (solid/dotted line, head, direction).
 */
export type SeqArrow =
  | "solidLine" // ->
  | "dashedLine" // -->
  | "solid" // ->>
  | "dashed" // -->>
  | "bidi" // <<->>
  | "dashedBidi" // <<-->>
  | "cross" // -x
  | "dashedCross" // --x
  | "async" // -)
  | "asyncDashed" // --)
  | "solidHalfBottom" // -|/
  | "dashedHalfBottom" // --|/
  | "solidRevHalfTop" // /|-
  | "dashedRevHalfTop" // /|--
  | "solidStickBottom" // -//
  | "dashedStickBottom" // --//
  | "solidRevStickTop" // //-
  | "dashedRevStickTop"; // //--

export interface SeqMessage {
  key: string;
  from: string;
  to: string;
  label: string;
  arrow: SeqArrow;
  /** Activation shortcut written right after the arrow: `->>+B` activates
   *  the target, `-->>-A` deactivates the source. */
  act?: "+" | "-";
  /** Central-connection marker `()` before the arrow (`A()->>B`). */
  centralFrom?: boolean;
  /** Central-connection marker `()` after the arrow (`A->>()B`). */
  centralTo?: boolean;
  srcLine: number;
}

export interface SeqNote {
  key: string;
  anchor: "left" | "right" | "over";
  of: string[];
  text: string;
  srcLine: number;
}

/** Verbatim positional line (frames, activations, ...) - keeps its order. */
export interface SeqRaw {
  key: string;
  line: string;
}

/** The frame kinds of mermaid v13: `loop`, `alt`/`else`, `par`/`and`,
 *  `opt`, `break`, `critical`/`option`, and the colored `rect rgb(...)`. */
export type SeqFrameKind = "loop" | "alt" | "par" | "opt" | "break" | "critical" | "rect";

/** One branch of a frame: the first branch carries the frame's condition,
 *  the others the `else` / `and` / `option` text (null when none). */
export interface SeqBranch {
  label: string | null;
  items: SeqItem[];
}

/** A frame (`loop ... end`) with its nested items; frames nest. */
export interface SeqFrame {
  key: string;
  kind: SeqFrameKind;
  branches: SeqBranch[];
  srcLine: number;
}

export type SeqItem = SeqMessage | SeqNote | SeqRaw | SeqFrame;

export interface SequenceModel {
  kind: "sequence";
  autonumber: boolean;
  participants: SeqParticipant[];
  items: SeqItem[];
}

// ---------------------------------------------------------------- class

export interface ClsEntity {
  id: string;
  members: string[];
  /** Generic parameter as written (`~T~`, `~K, V~`); null when the class
   *  has none. Kept on the declaration, never part of the id. */
  generic: string | null;
  /** The `namespace` block the class was declared in; null at top level. */
  namespace: string | null;
  /** The style classes it carries (`class A:::hot`; `class A hot` is not
   *  this form in a class diagram - it declares a class named "A hot"). */
  classes: string[];
  /** Its own `style` statement (null: none). */
  styleText: string | null;
  srcLine: number;
}

export type ClsRelKind =
  | "extends"
  | "composition"
  | "aggregation"
  | "association"
  | "dependency"
  | "realizes"
  | "link";

export interface ClsRel {
  key: string;
  from: string;
  to: string;
  kind: ClsRelKind;
  label: string | null;
  cardFrom: string | null;
  cardTo: string | null;
  srcLine: number;
}

export interface ClassModel {
  kind: "class";
  entities: ClsEntity[];
  rels: ClsRel[];
  classDefs: StyleDef[];
  extras: string[];
}

// ---------------------------------------------------------------- state

export interface StEntity {
  id: string;
  label: string | null;
  composite: boolean;
  inner: string[];
  /** `fork`, `join`, `choice` ... from `state X <<fork>>`; null for a
   *  plain state. */
  stereotype: string | null;
  /** The style classes it carries (`class A,B hot`, or `:::hot` on a
   *  transition's end). */
  classes: string[];
  /** Its own `style` statement (null: none). */
  styleText: string | null;
  srcLine: number;
}

export interface StRel {
  key: string;
  from: string;
  to: string;
  label: string | null;
  /** The `:::cls` marker on the transition's ends (null: none) - written
   *  with the transition, whose statement mermaid counts edges by. */
  fromClass: string | null;
  toClass: string | null;
  srcLine: number;
}

export interface StateModel {
  kind: "state";
  entities: StEntity[];
  rels: StRel[];
  classDefs: StyleDef[];
  /** The class applications a `:::cls` marker carries: their position in
   *  the entity's `classes` list (the list is application order, which the
   *  class attribute keeps). A class edit resets this and the markers -
   *  the edited text is written in its canonical form. */
  markerApps: Array<{ id: string; index: number }>;
  /** Lines the engine does not structure (notes, ...), kept verbatim and
   *  in place: mermaid counts edges by statement, so a moved note renumbers
   *  every edge after it. */
  extras: Array<{ text: string; srcLine: number }>;
}

// ---------------------------------------------------------------- er

export interface ErAttr {
  name: string;
  type: string | null;
  keys: string[];
  comment: string | null;
}

export interface ErEntity {
  id: string;
  attrs: ErAttr[];
  srcLine: number;
}

export type ErCard = "zeroOrOne" | "exactlyOne" | "zeroOrMore" | "oneOrMore";

export interface ErRel {
  key: string;
  from: string;
  to: string;
  left: ErCard;
  right: ErCard;
  identifying: boolean;
  label: string | null;
  srcLine: number;
}

export interface ErModel {
  kind: "er";
  entities: ErEntity[];
  rels: ErRel[];
  extras: string[];
}

// ---------------------------------------------------------------- mindmap

export interface MmNode {
  /** Position-derived stable key: m0, m0.1, m0.1.2 ... */
  key: string;
  /** The explicit id before the shape wrapper (`root((Mindmap))`), or null
   *  when the node is its bare text. */
  id: string | null;
  text: string;
  /** The exact shape wrappers around the text ("" for plain). */
  wrapOpen: string;
  wrapClose: string;
  icon: string | null;
  children: MmNode[];
  srcLine: number;
}

export interface MindmapModel {
  kind: "mindmap";
  root: MmNode;
}

// ---------------------------------------------------------------- pie

export interface PieSlice {
  key: string;
  label: string;
  value: number;
  srcLine: number;
}

export interface PieModel {
  kind: "pie";
  title: string | null;
  showData: boolean;
  slices: PieSlice[];
}

// ---------------------------------------------------------------- quadrant

/** A quadrant chart label as mermaid's own DB keeps it: trimmed, quotes
 *  left out. A markdown string (written `"`…`"`) stays one. */
export interface QuadLabel {
  text: string;
  md: boolean;
}

/** A point's or a class's styles, as mermaid validates them: `radius` (a
 *  whole number), `color` / `stroke-color` (a hex colour, `ff0000` keeps
 *  its missing `#`), `stroke-width` (`3px`). null: not set. */
export interface QuadStyles {
  radius: number | null;
  color: string | null;
  strokeColor: string | null;
  strokeWidth: number | null;
}

/** `x-axis <start> [--> [<end>]]`; a start label is required. `arrow` is
 *  true for `x-axis Low -->` (no end label): mermaid then draws the start
 *  label with a `⟶` appended. */
export interface QuadAxisStatement {
  kind: "axis";
  axis: "x" | "y";
  start: QuadLabel;
  end: QuadLabel | null;
  arrow: boolean;
  srcLine: number;
}

export interface QuadPointStatement {
  kind: "point";
  /** Position-derived stable key: p1, p2, ... in document order. */
  key: string;
  /** A point's name is its label: what is drawn beside the dot. */
  label: QuadLabel;
  /** Chart coordinates, 0…1 (x to the right, y upwards). */
  x: number;
  y: number;
  /** The class after `:::`; an unknown class is ignored by mermaid. */
  className: string | null;
  styles: QuadStyles;
  srcLine: number;
}

/**
 * One statement of a quadrant chart. Statements keep their document order:
 * mermaid draws the first-declared point on top, and the title's `data-ast`
 * id is its statement ordinal - reordering them changes the drawing's
 * markup. A repeated `title`, `quadrant-N` or axis statement is kept too;
 * the last one is the one that draws (`quadTitle`, `quadQuadrant`,
 * `quadAxisStart`).
 */
export type QuadStatement =
  /** `title <text>`: the rest of the line, trimmed, quotes included (mermaid
   *  draws a quoted title with its quotes). */
  | { kind: "title"; text: string; srcLine: number }
  | { kind: "accTitle"; text: string; srcLine: number }
  /** `accDescr: <text>`; a multi-line `accDescr { … }` is its text with
   *  line breaks, written back in that form. */
  | { kind: "accDescr"; text: string; srcLine: number }
  | QuadAxisStatement
  | { kind: "quadrant"; n: 1 | 2 | 3 | 4; label: QuadLabel; srcLine: number }
  | QuadPointStatement
  | { kind: "classDef"; name: string; styles: QuadStyles; srcLine: number }
  /** A line the engine does not structure; kept verbatim, in place. */
  | { kind: "raw"; text: string; srcLine: number };

export interface QuadrantModel {
  kind: "quadrant";
  /** Every statement in document order (see QuadStatement). */
  statements: QuadStatement[];
}

// ---------------------------------------------------------------- block

/** A label as mermaid's block grammar reads it: a quoted string (the
 *  quotes are grammar, not text - unlike a timeline's), optionally a
 *  markdown string (`["`…`"]`). */
export interface BlockLabel {
  text: string;
  md: boolean;
}

/** One mention of a block on a statement: `a`, `a["Label"]:2`, `a("L")`... */
export interface BlockMention {
  /** The id as written; a repeat of an id merges into its block. */
  id: string;
  /** The shape wrapper as written (`["` + `"]`, `((` + `))`, `<[` + `]>`
   *  for a block arrow ...; empty: the bare id, which draws its own text).
   *  Kept as written: the wrappers are mermaid's shape grammar. */
  wrapOpen: string;
  wrapClose: string;
  label: BlockLabel | null;
  /** `a:2`: the columns it takes (null: one). mermaid reads a span only
   *  right after a statement's FIRST block (`a --> b:2` is an error). */
  span: number | null;
  /** A block arrow's directions as written (`down`, `x, down`); null: no
   *  block arrow. */
  dirs: string | null;
}

/**
 * One statement of a block diagram. The order is the drawing: mermaid's
 * lexer treats line breaks as blanks, so blocks fill the grid in
 * DECLARATION order (wrapping at `columns n`; absent or `auto` = one row)
 * and mermaid numbers its edge ids (`edge:<a>-><b>`, `@2` for repeats) by
 * that order. A mention of a known id MERGES into its block (a later type
 * or label wins) and takes no grid cell, so the statements are kept as
 * written rather than resolved into blocks.
 */
export type BlockStmt =
  /** `<chain>`: a first mention and the links after it (`a --> b --> c`
   *  is one statement holding two edges). */
  | {
      kind: "chain";
      key: string;
      first: BlockMention;
      links: Array<{
        /** The edge's own key (its position in the document: e1, e2 ...). */
        key: string;
        /** The labelled edge's start link as written (`--`, `<--`, `==`).
         *  null: the link is unlabelled. */
        startLink: string | null;
        label: BlockLabel | null;
        /** The link as written: `-->`, `---`, `-.-`, `==>`, `--o`, `--x`,
         *  `<-->` ... (each draws its own line and ends). */
        link: string;
        node: BlockMention;
      }>;
      srcLine: number;
    }
  /** `columns 3` / `columns auto`: the level's grid (the last one wins). */
  | { kind: "columns"; count: string; srcLine: number }
  /** `space` / `space:n`: empty cells of the grid. */
  | { kind: "space"; key: string; span: number | null; srcLine: number }
  /** `block:id["label"]:span ... end` (its items are the composite's);
   *  a bare `block ... end` is anonymous (`named: false`) and writes back
   *  as `block` - mermaid names it `id-<n>` in its model only. `closed` is
   *  false where the source has no `end` (mermaid rejects such a document,
   *  and the text is not rewritten around the error). */
  | {
      kind: "composite";
      key: string;
      named: boolean;
      id: string;
      span: number | null;
      label: BlockLabel | null;
      /** What follows the composite's header as written (a header may take
       *  edges: `block:grp --> x`); null: nothing. */
      headerTail: string | null;
      closed: boolean;
      items: BlockStmt[];
      srcLine: number;
    }
  | { kind: "classDef"; name: string; styles: string; srcLine: number }
  | { kind: "class"; ids: string[]; name: string; srcLine: number }
  | { kind: "style"; ids: string[]; styles: string; srcLine: number }
  /** A line the engine does not structure; kept verbatim, in place. */
  | { kind: "raw"; text: string; srcLine: number };

export interface BlockModel {
  kind: "block";
  /** The header as written (`block-beta` or `block`). */
  header: string;
  items: BlockStmt[];
}

// ---------------------------------------------------------------- gantt

/**
 * One statement of a gantt chart. Statements keep their document order:
 * mermaid numbers the tasks (`task0`, `task1` on the bars), numbers the
 * id-less ones' AST ids by it, and a reordered statement list renumbers
 * the drawing.
 */
export type GanttStatement =
  /** `title <text>`: the rest of the statement, trimmed. */
  | { kind: "title"; text: string; srcLine: number }
  /** `dateFormat`/`axisFormat`/`excludes`/`includes`/`todayMarker`/
   *  `tickInterval` ... - kept as written. */
  | { kind: "setting"; text: string; srcLine: number }
  /** `section <name>`: the name is the rest of the line (colons are name
   *  text, unlike a task label's). */
  | { kind: "section"; key: string; name: string; srcLine: number }
  | GanttTask
  /** A line the engine does not structure; kept verbatim, in place. */
  | { kind: "raw"; text: string; srcLine: number };

/** `<label> : <tags>`: a task bar. The label can never hold a colon (the
 *  first one splits the statement); the tags are mermaid's own task data,
 *  kept as written. */
export interface GanttTask {
  kind: "task";
  /** Position-derived stable key: t1, t2, ... in document order. */
  key: string;
  label: string;
  /** `a1, 2026-01-01, 10d`, `after a1, 1w`, `milestone, m1, ...` ... */
  tags: string;
  srcLine: number;
}

export interface GanttModel {
  kind: "gantt";
  statements: GanttStatement[];
}

// ---------------------------------------------------------------- timeline

/** One event of a time period (`: LinkedIn`). An event text can never
 *  contain ` : ` - the grammar's separator - so a rename refuses one. */
export interface TlEvent {
  /** Stable key within its period: the period's key plus `.1`, `.2` ...
   *  (mermaid's own ids, `ev:<period>.<n>`, count the same way). */
  key: string;
  text: string;
  srcLine: number;
}

/** `<period> : <event> [: <event> ...]`: a time period and its events.
 *  A period may have none (it draws its label alone). */
export interface TlPeriod {
  kind: "period";
  /** Position-derived stable key: p1, p2, ... in document order. */
  key: string;
  /** The label as written (`2004`, `v1.2`, `Q1'24`); like the events it
   *  cannot contain ` : `. */
  period: string;
  events: TlEvent[];
  srcLine: number;
}

/** `section <name>`: the periods the document groups under it. */
export interface TlSection {
  kind: "section";
  /** Position-derived stable key: s1, s2, ... in document order. */
  key: string;
  /** The name as written; quotes are drawn literally (as mermaid does). */
  name: string;
  periods: TlPeriod[];
  srcLine: number;
}

/** A line the engine does not structure; kept verbatim, in place. */
export interface TlRaw {
  kind: "raw";
  text: string;
  srcLine: number;
}

/**
 * A timeline: sections and top-level periods in document order. The order
 * IS the drawing (mermaid numbers the periods and their events by it:
 * `per:N`, `ev:N.M`, `sec:N`), so statements are never reordered. The
 * title and the accessibility text are mermaid's own `title` / `accTitle:`
 * / `accDescr:` statements.
 */
export interface TimelineModel {
  kind: "timeline";
  /** As written after `title`, trimmed (quotes are drawn, not delimiters). */
  title: string | null;
  /** The line the title statement sits on (null: no title). */
  titleLine: number | null;
  accTitle: string | null;
  accDescr: string | null;
  items: Array<TlSection | TlPeriod | TlRaw>;
}

// ---------------------------------------------------------------- fallback

export interface TextModel {
  kind: "text";
  lines: string[];
}

export type DiagramModel =
  | FlowchartModel
  | SequenceModel
  | ClassModel
  | StateModel
  | ErModel
  | MindmapModel
  | PieModel
  | QuadrantModel
  | TimelineModel
  | GanttModel
  | BlockModel
  | TextModel;

// ---------------------------------------------------------------- document

export interface MeDoc {
  type: DiagramType;
  tier: EditTier;
  frontmatter: string[];
  /** Raw %%{init}%% directive, or null. */
  init: string | null;
  model: DiagramModel;
  /** True when some constructs were kept verbatim (limited canvas ops). */
  degraded: boolean;
  /** Layout pins for families without official position syntax (sequence,
   *  class, state, ER, mindmap): plain mermaid comment lines
   *  `%% me-pin key@{ x, y }` in svg user units, element top-left. Flowchart
   *  uses the official `A@{ x, y }` pin on its nodes instead. Kept sorted by
   *  key so serialization is deterministic. */
  /** Flowchart: carries comment pins, not official ones, here. */
  pins: PinComment[];
  /** Edge connection choices (`%% me-port from>to[@n] source=side[:offset]
   *  target=side[:offset]`) - plain mermaid comments, so stock mermaid
   *  renders the text as-is and draws the edges from the link endpoints.
   *  A connection always belongs to a shape: `key` is `from>to` (with
   *  `@2`, `@3`... for the 2nd/3rd parallel edge), `offset` is measured
   *  along the side like mermaid's `EdgePort.offset` (from the box's top on
   *  left/right sides, from its left on top/bottom). Sorted by `key`. */
  portPins?: PortPin[];
  /** Full-line `%%` comments of the structured non-flowchart families,
   *  kept in order and re-emitted after the body (their parsers work on
   *  masked lines, so the comments would otherwise be lost on the next
   *  serialization). Flowchart keeps them in place; the generic fallback
   *  round-trips verbatim. */
  comments: string[];
}

/** One comment-carried layout pin (see MeDoc.pins). */
export interface PinComment {
  key: string;
  x: number;
  y: number;
}

/** A side of a shape (`@mermaid-js/core` `Side`). */
export type PortSide = "top" | "right" | "bottom" | "left";

/** Where on a shape side a connection meets it: `side` plus the position
 *  along the side in mermaid's `EdgePort.offset` convention (absent:
 *  mermaid's own placement on that side). */
export interface PortSpec {
  side: PortSide;
  offset?: number;
}

/** One `%% me-port` comment: the connection choices for one edge. */
export interface PortPin {
  key: string;
  source?: PortSpec;
  target?: PortSpec;
}

export interface ParseError {
  message: string;
  line?: number;
}

export type ParseResult =
  | { ok: true; doc: MeDoc }
  | { ok: false; error: ParseError };

// ---------------------------------------------------------------- ops

export type MeOp =
  | { op: "rename"; key: string; label: string }
  | { op: "movePin"; key: string; pt: Pt }
  /** Flowchart: connect an edge's end to another shape's node id. Refused
   *  when the target is no node in the diagram (a connection is always
   *  to a shape). */
  | { op: "rewireEdge"; key: string; from?: string; to?: string }
  /** Choose where an edge's ends meet their shapes (`portPins`; both
   *  `source` and `target` null: clear the edge's choice). */
  | { op: "setPortPin"; key: string; source?: PortSpec | null; target?: PortSpec | null }  | { op: "unpin"; key: string }
  /** Comment-carried layout pin for families without official pin syntax
   *  (sequence participants, class/state/ER entities, mindmap nodes). */
  | { op: "setPinComment"; key: string; pt: Pt }
  | { op: "removePinComment"; key: string }
  /** Drop every manual position (official pins and comment pins) so the
   *  auto layout governs again — the Auto layout button. */
  | { op: "clearPins" }
  | {
      op: "addNode";
      label?: string;
      shape?: FcShape;
      group?: string | null;
      /** Pin the new node here (flowchart): official `A@{ x, y }` syntax. */
      pt?: Pt;
    }
  | {
      op: "addEdge";
      from: string;
      to: string;
      label?: string | null;
      head?: FcHead;
      headStart?: boolean;
      headStartSym?: "o" | "x" | null;
      line?: FcLine;
      invisible?: boolean;
    }
  | { op: "setEdgeStyle"; key: string; head?: FcHead; line?: FcLine }
  /** A flowchart edge's own `linkStyle` statement (null/empty: remove it). */
  | { op: "setLinkStyle"; key: string; styleText: string | null }
  | { op: "setShape"; key: string; shape: FcShape }
  | { op: "setArrow"; key: string; arrow: SeqArrow }
  /** Sequence message activation shortcut (null: none). */
  | { op: "setActivation"; key: string; act: "+" | "-" | null }
  /** Sequence message central-connection markers before / after the arrow. */
  | { op: "setCentral"; key: string; from: boolean; to: boolean }
  | { op: "setRelKind"; key: string; kind: string }
  | {
      op: "setCards";
      key: string;
      left: ErCard;
      right: ErCard;
      identifying: boolean;
    }
  | { op: "setGroup"; key: string; group: string | null }
  | { op: "addGroup"; label: string }
  /** An entity's own `style` statement (flowchart, class, state; null/empty:
   *  remove it). */
  | { op: "setNodeStyle"; id: string; styleText: string | null }
  /** Replace the style classes an entity carries (`class A,B name` /
   *  `A:::name`; flowchart, class, state). */
  | { op: "setNodeClasses"; id: string; classes: string[] }
  /** Define a class (`classDef`; flowchart, class, state); the name is
   *  made usable and unique. */
  | { op: "addClassDef"; name?: string; styleText?: string }
  /** Change a class definition's styles (an empty style is ignored: a
   *  style-less `classDef` is invalid mermaid). */
  | { op: "setClassDef"; name: string; styleText: string }
  /** Rename a class definition; the entities carrying it follow. */
  | { op: "renameClassDef"; name: string; next: string }
  /** Delete a class definition; the entities carrying it lose the class. */
  | { op: "removeClassDef"; name: string }
  | { op: "delete"; key: string }
  | { op: "addParticipant"; label: string; actor?: boolean }
  | {
      op: "addMessage";
      from: string;
      to: string;
      label?: string;
      arrow?: SeqArrow;
      /** Frame key: the message goes into the frame's last branch. */
      into?: string;
    }
  | {
      op: "addNote";
      anchor: "left" | "right" | "over";
      of: string[];
      text: string;
      /** Frame key: the note goes into the frame's last branch. */
      into?: string;
    }
  /** A sequence frame (loop / alt / par / opt / break / critical / rect);
   *  alt, par and critical get both branches. */
  | { op: "addFrame"; kind: SeqFrameKind; label?: string }
  | { op: "setAutonumber"; on: boolean }
  | { op: "addClass"; label?: string }
  | { op: "addState"; label?: string }
  | { op: "setMembers"; key: string; members: string[] }
  | {
      op: "addRel";
      from: string;
      to: string;
      label?: string | null;
      kind?: string;
      left?: ErCard;
      right?: ErCard;
      identifying?: boolean;
    }
  | { op: "setAttrs"; key: string; attrs: ErAttr[] }
  | { op: "addChild"; parent: string | null; text?: string }
  | { op: "addSlice"; label?: string; value?: number }
  | { op: "setSliceValue"; key: string; value: number }
  /** A quadrant chart point at chart coordinates 0…1 (the centre of the
   *  chart when none are given). */
  | { op: "addPoint"; label?: string; x?: number; y?: number }
  /** Move a quadrant chart point to chart coordinates (clamped to 0…1). */
  | { op: "movePoint"; key: string; x: number; y: number }
  /** A quadrant chart point's inline styles; the class it carries is kept. */
  | { op: "setPointStyle"; key: string; styles: QuadStyles }
  /** Append a time period with its first event (a timeline). */
  | { op: "addPeriod"; label?: string; event?: string; into?: string }
  /** Append an event to a time period. */
  | { op: "addEvent"; period: string; text?: string }
  /** Append a section (`section <name>`; timeline and gantt). */
  | { op: "addSection"; name?: string }
  /** Append a gantt task (`<label> : <tags>`), into the section `into`
   *  names when given. */
  | { op: "addTask"; label?: string; tags?: string; into?: string }
  /** A gantt task's own data (`: a1, 2026-01-01, 10d`), kept as mermaid
   *  reads it (null/empty: refused - a task is its `label : tags`). */
  | { op: "setTaskTags"; key: string; tags: string | null }
  /** Append a block diagram block (`id["Label"]`), into the composite
   *  `into` names when given. `wrap` is one of the block shape names
   *  (`BLOCK_SHAPES`); omitted: the plain rectangle. */
  | { op: "addBlock"; label?: string; into?: string; wrap?: string }
  /** Append a block diagram edge (`from --> to`, labelled when given). */
  | { op: "addBlockEdge"; from: string; to: string; label?: string | null; into?: string }
  /** Append a block diagram composite (`block:id ... end`). */
  | { op: "addComposite"; into?: string }
  /** Append a block diagram `space` cell (`space:n`). */
  | { op: "addSpace"; span?: number | null; into?: string }
  /** A block's shape: one of the `BLOCK_SHAPES` names. */
  | { op: "setBlockWrap"; key: string; wrap: string }
  /** The columns a block, composite or space takes (null/1: one). */
  | { op: "setBlockSpan"; key: string; span: number | null }
  /** A block edge's link token as written (`-->`, `---`, `-.-`, `==`,
   *  `--o`, `--x`, `<-->` ...). */
  | { op: "setBlockLink"; key: string; link: string }
  /** A cell move: the statement that declares `key` goes before/after the
   *  statement that declares `before`/`after`. */
  | { op: "moveBlock"; key: string; before?: string; after?: string };

// ---------------------------------------------------------------- stats

export interface DocStats {
  nodes: number;
  edges: number;
  extra: number;
}
