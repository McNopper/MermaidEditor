// Edge-path surgery: when a pinned node moves after a render, mermaid's
// edge paths still anchor at the old node border. Shifting the endpoint
// (and the adjacent bezier control point) of every incident path re-anchors
// edges at the new border - cheap, deterministic, and testable without a
// DOM. Pure string math on path `d` attributes.

import type { Pt } from "./types";

const CMD_RE = /[MmLlHhVvCcSsQqTtAaZz]/;
const NUM_RE = /-?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g;

/** A normalized absolute path segment. Arcs keep their raw numbers. */
interface Seg {
  cmd: string; // uppercase command (H/V normalized to L, arcs to A)
  pts: Pt[]; // absolute coordinate pairs
  arc?: number[]; // raw arc parameters when cmd is A/a
}

function tokenize(d: string): { cmds: string[]; nums: number[][] } {
  const cmds: string[] = [];
  const nums: number[][] = [];
  for (const part of d.split(/(?=[MmLlHhVvCcSsQqTtAaZz])/)) {
    const first = part[0];
    if (!first) continue;
    const m = CMD_RE.exec(first);
    if (!m) continue;
    const cmd = m[0];
    const rest = part.slice(1);
    const cur: number[] = [];
    NUM_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = NUM_RE.exec(rest)) !== null) {
      cur.push(parseFloat(match[0]));
    }
    cmds.push(cmd);
    nums.push(cur);
  }
  return { cmds, nums };
}

const BEZIER = new Set(["C", "S", "Q", "T"]);

/** Convert an SVG path to absolute commands so endpoints can be shifted. */
function absolutize(d: string): Seg[] {
  const { cmds, nums } = tokenize(d);
  const segs: Seg[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const pairs = (arr: number[], rel: boolean): Pt[] => {
    const pts: Pt[] = [];
    for (let i = 0; i + 1 < arr.length; i += 2) {
      const x = arr[i] ?? 0;
      const y = arr[i + 1] ?? 0;
      pts.push({ x: x + (rel ? cx : 0), y: y + (rel ? cy : 0) });
    }
    return pts;
  };
  for (let i = 0; i < cmds.length; i++) {
    const cmd = cmds[i] ?? "M";
    const arr = nums[i] ?? [];
    const isLower = cmd === cmd.toLowerCase();
    const rel = isLower && cmd !== "z" && cmd !== "Z";
    const up = cmd.toUpperCase();

    if (up === "Z") {
      cx = sx;
      cy = sy;
      segs.push({ cmd: "Z", pts: [] });
      continue;
    }

    if (up === "A") {
      // One absolute segment per 7-parameter arc tuple (a single A command
      // may carry several tuples, each relative to the previous endpoint).
      // Normalize to uppercase A so endpoints can be shifted uniformly.
      for (let k = 0; k + 6 < arr.length; k += 7) {
        const ax = (arr[k + 5] ?? 0) + (rel ? cx : 0);
        const ay = (arr[k + 6] ?? 0) + (rel ? cy : 0);
        cx = ax;
        cy = ay;
        segs.push({
          cmd: "A",
          pts: [{ x: ax, y: ay }],
          arc: [arr[k] ?? 0, arr[k + 1] ?? 0, arr[k + 2] ?? 0, arr[k + 3] ?? 0, arr[k + 4] ?? 0, ax, ay],
        });
      }
      continue;
    }

    if (up === "H" || up === "V") {
      // Normalize to absolute L segments with one point each: H/V carry a
      // single coordinate per value (emit writes x y pairs, so keeping H/V
      // here emitted invalid `H x y` and never advanced cx/cy per value).
      for (const v of arr) {
        if (up === "H") cx = rel ? cx + v : v;
        else cy = rel ? cy + v : v;
        segs.push({ cmd: "L", pts: [{ x: cx, y: cy }] });
      }
      continue;
    }
    let pts: Pt[];
    switch (up) {
      case "M":
      case "L":
        pts = pairs(arr, rel);
        break;
      case "C":
      case "S":
      case "Q":
      case "T":
        pts = pairs(arr, rel);
        break;
      default:
        continue;
    }
    // M with extra pairs becomes implicit L segments.
    if (up === "M" && pts.length > 0) {
      const first = pts[0];
      if (first) {
        cx = first.x;
        cy = first.y;
        sx = cx;
        sy = cy;
      }
      segs.push({ cmd: "M", pts: first ? [first] : [] });
      for (let k = 1; k < pts.length; k++) {
        const p = pts[k];
        if (p) segs.push({ cmd: "L", pts: [p] });
      }
      continue;
    }
    const lastPt = pts[pts.length - 1];
    if (lastPt) {
      cx = lastPt.x;
      cy = lastPt.y;
    }
    segs.push({ cmd: up, pts });
  }
  return segs;
}

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function emit(segs: Seg[]): string {
  let out = "";
  for (const seg of segs) {
    if (seg.cmd === "Z") {
      out += "Z";
      continue;
    }
    out += seg.cmd;
    if (seg.arc) {
      const arc = seg.arc;
      // Emit the current endpoint from seg.pts (which shifts mutate), never
      // a stale copy of the input numbers.
      const end = seg.pts[seg.pts.length - 1];
      const ex = end ? end.x : (arc[5] ?? 0);
      const ey = end ? end.y : (arc[6] ?? 0);
      out += `${fmt(arc[0] ?? 0)} ${fmt(arc[1] ?? 0)} ${fmt(arc[2] ?? 0)} ${fmt(arc[3] ?? 0)} ${fmt(arc[4] ?? 0)} ${fmt(ex)} ${fmt(ey)} `;
      out = out.trimEnd();
      continue;
    }
    for (const p of seg.pts) out += `${fmt(p.x)} ${fmt(p.y)} `;
    out = out.trimEnd();
  }
  return out;
}

/**
 * Shift the start and/or end anchor of a path by the given deltas. Only the
 * anchor point and its adjacent bezier control point move, so the approach
 * tangent keeps its direction and the rest of the route keeps its shape.
 */
export function shiftPathD(d: string, shift: { start?: Pt; end?: Pt }): string {
  if (!shift.start && !shift.end) return d;
  const segs = absolutize(d);
  const pointSegs = segs.filter((s) => s.cmd !== "Z" && s.pts.length > 0);
  if (pointSegs.length === 0) return d;

  // Flat point list; segments share the point objects, so mutation here
  // updates the segments in place.
  const flat: Pt[] = [];
  const segCmds: string[] = [];
  for (const seg of pointSegs) {
    for (const p of seg.pts) {
      flat.push(p);
      segCmds.push(seg.cmd);
    }
  }
  if (flat.length === 0) return d;

  if (shift.start) {
    const anchor = flat[0];
    if (anchor) {
      anchor.x += shift.start.x;
      anchor.y += shift.start.y;
    }
    const nextCmd = segCmds[1];
    const next = flat[1];
    if (next && nextCmd && BEZIER.has(nextCmd)) {
      next.x += shift.start.x;
      next.y += shift.start.y;
    }
  }
  if (shift.end) {
    const last = flat.length - 1;
    const anchor = flat[last];
    if (anchor) {
      anchor.x += shift.end.x;
      anchor.y += shift.end.y;
    }
    const prevCmd = segCmds[segCmds.length - 1];
    const prev = flat[last - 1];
    if (prev && prevCmd && BEZIER.has(prevCmd)) {
      prev.x += shift.end.x;
      prev.y += shift.end.y;
    }
  }
  return emit(pointSegs);
}

/**
 * Translate an entire path rigidly by `(dx, dy)`: every coordinate pair of
 * every segment (including arc endpoints) moves by the same delta, so a
 * self-loop keeps its exact shape when its node moves. Pure string math.
 */
export function translatePathD(d: string, dx: number, dy: number): string {
  if (dx === 0 && dy === 0) return d;
  const segs = absolutize(d);
  for (const seg of segs) {
    for (const p of seg.pts) {
      p.x += dx;
      p.y += dy;
    }
  }
  return emit(segs);
}

/** First and last absolute points of a path (for anchor-in-box tests). */
export function pathEndpoints(d: string): { first: Pt; last: Pt } | null {
  const segs = absolutize(d);
  const pointSegs = segs.filter((s) => s.cmd !== "Z" && s.pts.length > 0);
  if (pointSegs.length === 0) return null;
  const firstSeg = pointSegs[0];
  const lastSeg = pointSegs[pointSegs.length - 1];
  const first = firstSeg?.pts[0];
  const last = lastSeg?.pts[lastSeg.pts.length - 1];
  return first && last ? { first, last } : null;
}

/**
 * Does point `p` sit inside the (slightly expanded) box? Used to decide
 * whether a path endpoint anchors at a given node's border.
 */
export function pointInBox(
  p: Pt,
  box: { x: number; y: number; w: number; h: number },
  slack = 4,
): boolean {
  return (
    p.x >= box.x - slack &&
    p.x <= box.x + box.w + slack &&
    p.y >= box.y - slack &&
    p.y <= box.y + box.h + slack
  );
}
