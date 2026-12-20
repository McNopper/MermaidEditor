// Flowchart shape names, exactly as mermaid v13's "Shape reference" table
// documents them (Semantic Name | Shape Name | Short Name), plus the
// classic-syntax headings for the shapes that have both forms. The palette,
// the properties panel and the New-node menu all read this one table.
//
// The fifteen classic shapes are modeled directly (FcShape's literal
// members); every other official named shape is carried losslessly as
// `named:<short name>` and serialized with the metadata syntax
// `A@{ shape: doc, label: "Document" }`.

import type { FcShape } from "./types";

export interface ShapeInfo {
  /** The model shape (`named:<short>` for metadata-only shapes). */
  shape: FcShape;
  /** Shape Name - the official display name. */
  name: string;
  /** Semantic Name - what the shape stands for in the reference. */
  semantic: string;
  /** Short Name of the `@{ shape: ... }` syntax. */
  short: string;
  /** A short default label for new nodes of this shape. */
  hint: string;
  /** The classic-syntax name where it differs (e.g. Parallelogram). */
  classic?: string;
}

/** The classic shapes in palette order. */
export const FC_SHAPE_INFO: ShapeInfo[] = [
  { shape: "square", name: "Rectangle", semantic: "Process", short: "rect", hint: "Step" },
  { shape: "round", name: "Rounded Rectangle", semantic: "Event", short: "rounded", hint: "Event", classic: "Round edges" },
  { shape: "stadium", name: "Stadium", semantic: "Terminal Point", short: "stadium", hint: "Start / end" },
  { shape: "diamond", name: "Diamond", semantic: "Decision", short: "diam", hint: "Decision", classic: "Rhombus" },
  { shape: "circle", name: "Circle", semantic: "Start", short: "circle", hint: "Start" },
  { shape: "dblcircle", name: "Double Circle", semantic: "Stop", short: "dbl-circ", hint: "Stop" },
  { shape: "hexagon", name: "Hexagon", semantic: "Prepare Conditional", short: "hex", hint: "Prepare" },
  { shape: "cylinder", name: "Cylinder", semantic: "Database", short: "cyl", hint: "Database" },
  { shape: "subroutine", name: "Framed Rectangle", semantic: "Subprocess", short: "fr-rect", hint: "Subprocess", classic: "Subroutine" },
  { shape: "parallelogram", name: "Lean Right", semantic: "Data Input/Output", short: "lean-r", hint: "Input", classic: "Parallelogram" },
  { shape: "parallelogramAlt", name: "Lean Left", semantic: "Data Input/Output", short: "lean-l", hint: "Output", classic: "Parallelogram alt" },
  { shape: "trapezoid", name: "Trapezoid Base Bottom", semantic: "Priority Action", short: "trap-b", hint: "Priority", classic: "Trapezoid" },
  { shape: "trapezoidAlt", name: "Trapezoid Base Top", semantic: "Manual Operation", short: "trap-t", hint: "Manual", classic: "Trapezoid alt" },
  { shape: "flag", name: "Flag", semantic: "Paper Tape", short: "flag", hint: "Tag", classic: "Asymmetric" },
  { shape: "text", name: "Text Block", semantic: "Text Block", short: "text", hint: "Note" },
];

/** Every other named shape of the v13 reference (Semantic | Shape | Short),
 *  offered through the metadata syntax. */
export interface NamedShapeInfo {
  short: string;
  name: string;
  semantic: string;
}

export const NAMED_SHAPES: NamedShapeInfo[] = [
  { short: "bang", name: "Bang", semantic: "Bang" },
  { short: "browser", name: "Browser", semantic: "Browser" },
  { short: "bucket", name: "Bucket", semantic: "Bucket" },
  { short: "notch-rect", name: "Notched Rectangle", semantic: "Card" },
  { short: "cloud", name: "Cloud", semantic: "Cloud" },
  { short: "hourglass", name: "Hourglass", semantic: "Collate" },
  { short: "bolt", name: "Lightning Bolt", semantic: "Com Link" },
  { short: "brace", name: "Curly Brace", semantic: "Comment" },
  { short: "brace-r", name: "Curly Brace", semantic: "Comment Right" },
  { short: "braces", name: "Curly Braces", semantic: "Comment with braces on both sides" },
  { short: "console", name: "Console", semantic: "Console (terminal window)" },
  { short: "datastore", name: "Data Store", semantic: "Data Store" },
  { short: "delay", name: "Half-Rounded Rectangle", semantic: "Delay" },
  { short: "h-cyl", name: "Horizontal Cylinder", semantic: "Direct Access Storage" },
  { short: "lin-cyl", name: "Lined Cylinder", semantic: "Disk Storage" },
  { short: "curv-trap", name: "Curv Trapezoid", semantic: "Display" },
  { short: "div-rect", name: "Divided Rectangle", semantic: "Divided Process" },
  { short: "doc", name: "Document", semantic: "Document" },
  { short: "tri", name: "Triangle", semantic: "Extract" },
  { short: "folder", name: "Folder", semantic: "Folder" },
  { short: "fork", name: "Filled Rectangle", semantic: "Fork/Join" },
  { short: "win-pane", name: "Window Pane", semantic: "Internal Storage" },
  { short: "f-circ", name: "Filled Circle", semantic: "Junction" },
  { short: "lin-doc", name: "Lined Document", semantic: "Lined Document" },
  { short: "lin-rect", name: "Lined Rectangle", semantic: "Lined/Shaded Process" },
  { short: "notch-pent", name: "Trapezoidal Pentagon", semantic: "Loop Limit" },
  { short: "flip-tri", name: "Flipped Triangle", semantic: "Manual File" },
  { short: "sl-rect", name: "Sloped Rectangle", semantic: "Manual Input" },
  { short: "docs", name: "Stacked Document", semantic: "Multi-Document" },
  { short: "st-rect", name: "Stacked Rectangle", semantic: "Multi-Process" },
  { short: "odd", name: "Odd", semantic: "Odd" },
  { short: "person", name: "Person", semantic: "Person" },
  { short: "sm-circ", name: "Small Circle", semantic: "Start" },
  { short: "fr-circ", name: "Framed Circle", semantic: "Stop" },
  { short: "bow-rect", name: "Bow Tie Rectangle", semantic: "Stored Data" },
  { short: "cross-circ", name: "Crossed Circle", semantic: "Summary" },
  { short: "tag-doc", name: "Tagged Document", semantic: "Tagged Document" },
  { short: "tag-rect", name: "Tagged Rectangle", semantic: "Tagged Process" },
];

/** The named shapes the palette offers (the full list sits in the
 *  properties panel's shape selector). */
export const PALETTE_NAMED_SHORTS = [
  "doc", "lin-doc", "docs", "notch-rect", "lin-rect", "div-rect", "tag-rect",
  "sm-circ", "fr-circ", "fork", "hourglass", "bolt", "h-cyl", "lin-cyl",
  "delay", "datastore", "tri", "flip-tri", "sl-rect", "person", "cloud",
  "notch-pent", "st-rect", "win-pane",
];

export const NAMED_PREFIX = "named:";

export function isNamedShape(shape: string): shape is `named:${string}` {
  return shape.startsWith(NAMED_PREFIX);
}

/** The `@{ shape: ... }` short name of a metadata-only shape. */
export function namedShapeName(shape: `named:${string}`): string {
  return shape.slice(NAMED_PREFIX.length);
}

export function namedShape(short: string): FcShape {
  return `${NAMED_PREFIX}${short}` as FcShape;
}

/** Display info for any model shape (classic or named). */
export function shapeInfoFor(shape: FcShape): ShapeInfo | NamedShapeInfo {
  if (isNamedShape(shape)) {
    const short = namedShapeName(shape);
    return NAMED_SHAPES.find((n) => n.short === short) ?? { short, name: short, semantic: short };
  }
  return FC_SHAPE_INFO.find((c) => c.shape === shape) ?? FC_SHAPE_INFO[0] as ShapeInfo;
}

/** A shape's official display name. */
export function shapeDisplayName(shape: FcShape): string {
  const info = shapeInfoFor(shape);
  return info.name;
}

/** "Shape Name — Semantic Name (classic name)" for tooltips. */
export function shapeTooltip(shape: FcShape): string {
  const info = shapeInfoFor(shape);
  const classic = "classic" in info && info.classic ? ` (${info.classic})` : "";
  return `${info.name} — ${info.semantic}${classic}`;
}
