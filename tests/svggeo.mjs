// SVG geometry oracle for tests: sample a drawn outline/path into points
// in SVG user units and measure where arrowheads and path ends land -
// against the SHAPE'S DRAWN OUTLINE (not its bounding rectangle).

/** Sample an SVG `d` into points in order (curves and arcs subdivided). */
export function samplePathD(d) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/g) ?? [];
  const pts = [];
  let i = 0;
  let cmd = "";
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let lastC = null;
  let lastQ = null;
  const num = () => Number(tokens[i++]);
  const lineTo = (nx, ny) => {
    x = nx;
    y = ny;
    pts.push({ x, y });
  };
  const steps = 16;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[a-zA-Z]$/.test(t)) {
      cmd = t;
      i += 1;
      if (cmd === "Z" || cmd === "z") {
        pts.push({ x: sx, y: sy });
        x = sx;
        y = sy;
        continue;
      }
    }
    const rel = cmd >= "a" && cmd <= "z";
    const up = cmd.toUpperCase();
    switch (up) {
      case "M": {
        const nx = num() + (rel ? x : 0);
        const ny = num() + (rel ? y : 0);
        lineTo(nx, ny);
        sx = x;
        sy = y;
        cmd = rel ? "l" : "L";
        lastC = lastQ = null;
        break;
      }
      case "L": {
        lineTo(num() + (rel ? x : 0), num() + (rel ? y : 0));
        lastC = lastQ = null;
        break;
      }
      case "H": {
        lineTo(num() + (rel ? x : 0), y);
        lastC = lastQ = null;
        break;
      }
      case "V": {
        lineTo(x, num() + (rel ? y : 0));
        lastC = lastQ = null;
        break;
      }
      case "Q": {
        const qx = num() + (rel ? x : 0);
        const qy = num() + (rel ? y : 0);
        const nx = num() + (rel ? x : 0);
        const ny = num() + (rel ? y : 0);
        for (let s = 1; s <= steps; s++) {
          const t2 = s / steps;
          const u = 1 - t2;
          pts.push({
            x: u * u * x + 2 * u * t2 * qx + t2 * t2 * nx,
            y: u * u * y + 2 * u * t2 * qy + t2 * t2 * ny,
          });
        }
        x = nx;
        y = ny;
        lastQ = [qx, qy];
        lastC = null;
        break;
      }
      case "T": {
        const qx = lastQ ? 2 * x - lastQ[0] : x;
        const qy = lastQ ? 2 * y - lastQ[1] : y;
        const nx = num() + (rel ? x : 0);
        const ny = num() + (rel ? y : 0);
        for (let s = 1; s <= steps; s++) {
          const t2 = s / steps;
          const u = 1 - t2;
          pts.push({
            x: u * u * x + 2 * u * t2 * qx + t2 * t2 * nx,
            y: u * u * y + 2 * u * t2 * qy + t2 * t2 * ny,
          });
        }
        x = nx;
        y = ny;
        lastQ = [qx, qy];
        break;
      }
      case "C":
      case "S": {
        let c1x = x;
        let c1y = y;
        if (up === "C") {
          c1x = num() + (rel ? x : 0);
          c1y = num() + (rel ? y : 0);
        } else if (lastC) {
          c1x = 2 * x - lastC[0];
          c1y = 2 * y - lastC[1];
        }
        const c2x = num() + (rel ? x : 0);
        const c2y = num() + (rel ? y : 0);
        const nx = num() + (rel ? x : 0);
        const ny = num() + (rel ? y : 0);
        for (let s = 1; s <= steps; s++) {
          const t2 = s / steps;
          const u = 1 - t2;
          pts.push({
            x: u * u * u * x + 3 * u * u * t2 * c1x + 3 * u * t2 * t2 * c2x + t2 * t2 * t2 * nx,
            y: u * u * u * y + 3 * u * u * t2 * c1y + 3 * u * t2 * t2 * c2y + t2 * t2 * t2 * ny,
          });
        }
        x = nx;
        y = ny;
        lastC = [c2x, c2y];
        lastQ = null;
        break;
      }
      case "A": {
        const rx = Math.abs(num());
        const ry = Math.abs(num());
        const phi = (num() * Math.PI) / 180;
        const largeArc = num() !== 0;
        const sweep = num() !== 0;
        const nx = num() + (rel ? x : 0);
        const ny = num() + (rel ? y : 0);
        arcPoints(pts, x, y, rx, ry, phi, largeArc, sweep, nx, ny, steps);
        x = nx;
        y = ny;
        lastC = lastQ = null;
        break;
      }
      default:
        throw new Error(`samplePathD: unsupported command ${cmd}`);
    }
  }
  return pts;
}

/** Endpoint-to-centre SVG arc conversion, sampled into points. */
function arcPoints(out, x0, y0, rx, ry, phi, largeArc, sweep, x1, y1, steps) {
  if (rx < 1e-6 || ry < 1e-6 || (Math.abs(x0 - x1) < 1e-9 && Math.abs(y0 - y1) < 1e-9)) {
    out.push({ x: x1, y: y1 });
    return;
  }
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const dx = (x0 - x1) / 2;
  const dy = (y0 - y1) / 2;
  const xp = c * dx + s * dy;
  const yp = -s * dx + c * dy;
  const lambda = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  const f = lambda > 1 ? Math.sqrt(lambda) : 1;
  rx *= f;
  ry *= f;
  const num = Math.max(0, rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp);
  const den = rx * rx * yp * yp + ry * ry * xp * xp || 1;
  const sign = largeArc !== sweep ? 1 : -1;
  const coef = sign * Math.sqrt(num / den);
  const cxp = (coef * (rx * yp)) / ry;
  const cyp = (coef * (-ry * xp)) / rx;
  const cx = c * cxp - s * cyp + (x0 + x1) / 2;
  const cy = s * cxp + c * cyp + (y0 + y1) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const th0 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dth = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  if (sweep && dth < 0) dth += 2 * Math.PI;
  const n = Math.max(steps, Math.ceil((Math.abs(dth) / (Math.PI / 2)) * steps));
  for (let k = 1; k <= n; k++) {
    const th = th0 + (dth * k) / n;
    const lx = rx * Math.cos(th);
    const ly = ry * Math.sin(th);
    out.push({ x: c * lx - s * ly + cx, y: s * lx + c * ly + cy });
  }
}

function distToSegment(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

/** Minimum Euclidean distance from point `p` to a closed outline polyline. */
export function distToOutline(p, outline) {
  let best = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const d = distToSegment(p, outline[i], outline[(i + 1) % outline.length]);
    if (d < best) best = d;
  }
  return best;
}

/** Even-odd point-in-polygon (true strictly inside). */
export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

const numAttr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? Number(m[1]) : null;
};

/**
 * Every drawn shape outline of a flowchart node `<g data-ast="n:...">` in
 * root user units: multi-part shapes (stacked rectangles/sheets drawn in
 * translated `<g>`s, a person's head circle above its body rect) return
 * several outlines, one per shape element.
 */
export function nodeOutlines(svg, astName) {
  const esc = astName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagRe = new RegExp(`<g[^>]*data-ast="${esc}"[^>]*>`);
  const gm = tagRe.exec(svg);
  if (!gm) return [];
  const nextNode = /<g[^>]*data-ast="n:/.exec(svg.slice(gm.index + gm[0].length));
  const end = nextNode ? gm.index + gm[0].length + nextNode.index : svg.length;
  const region = svg.slice(gm.index + gm[0].length, end);
  const rootTr = /transform="translate\(([\d.-]+)[, ]+([\d.-]+)\)"/.exec(gm[0]);
  const rx = rootTr ? Number(rootTr[1]) : 0;
  const ry = rootTr ? Number(rootTr[2]) : 0;

  const outlines = [];
  // Stack of accumulated translates for nested <g> wrappers inside the node.
  const stack = [{ x: rx, y: ry }];
  const tagAll = /<\/?(?:g|rect|circle|ellipse|polygon|path|text)\b[^>]*>/g;
  for (const m of region.matchAll(tagAll)) {
    const tag = m[0];
    if (tag.startsWith("</g")) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (tag.startsWith("<g")) {
      const tr = /transform="translate\(([\d.-]+)[, ]+([\d.-]+)\)"/.exec(tag);
      const top = stack[stack.length - 1];
      stack.push({ x: top.x + (tr ? Number(tr[1]) : 0), y: top.y + (tr ? Number(tr[2]) : 0) });
      continue;
    }
    if (tag.startsWith("<text")) break; // past the shapes into the label
    const kind = tag.slice(1, tag.indexOf(/[\s>]/.exec(tag)?.[0] ?? ">"));
    const ox = stack[stack.length - 1].x;
    const oy = stack[stack.length - 1].y;
    const off = (x, y) => ({ x: x + ox, y: y + oy });
    let local = [];
    if (kind === "rect") {
      const x = numAttr(tag, "x") ?? 0;
      const y = numAttr(tag, "y") ?? 0;
      const w = numAttr(tag, "width") ?? 0;
      const h = numAttr(tag, "height") ?? 0;
      local = [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ];
    } else if (kind === "circle" || kind === "ellipse") {
      const cx = numAttr(tag, "cx") ?? 0;
      const cy = numAttr(tag, "cy") ?? 0;
      const r0 = numAttr(tag, "r");
      const rx0 = r0 ?? numAttr(tag, "rx") ?? 0;
      const ry0 = r0 ?? numAttr(tag, "ry") ?? 0;
      for (let k = 0; k < 96; k++) {
        const a = (k / 96) * 2 * Math.PI;
        local.push({ x: cx + rx0 * Math.cos(a), y: cy + ry0 * Math.sin(a) });
      }
    } else if (kind === "polygon") {
      const raw = (/\spoints="([^"]*)"/.exec(tag)?.[1] ?? "").split(/[\s,]+/).filter(Boolean).map(Number);
      for (let i = 0; i + 1 < raw.length; i += 2) local.push({ x: raw[i], y: raw[i + 1] });
    } else if (kind === "path") {
      const d = /\sd="([^"]*)"/.exec(tag)?.[1] ?? "";
      local = samplePathD(d);
    }
    if (local.length >= 2) outlines.push(local.map((p) => off(p.x, p.y)));
  }
  return outlines;
}

/** Distance from `p` to the nearest drawn outline of a multi-part node. */
export function distToShape(p, outlines) {
  let best = Infinity;
  for (const o of outlines) best = Math.min(best, distToOutline(p, o));
  return best;
}

/** Drawn flowchart edges from a rendered SVG: `ast` pair, `from`/`to` ids
 *  and start/target-tip points in root user units. */
export function drawnEdges(svg) {
  const out = [];
  const groups = svg.matchAll(/<g class="edge[^"]*"[^>]*data-ast="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g);
  for (const g of groups) {
    const ast = g[1].replace(/&gt;/g, ">").replace(/#\d+$/, "");
    if (!ast.startsWith("e:")) continue;
    const pair = ast.slice(2);
    const sep = pair.indexOf(">");
    if (sep < 0) continue;
    const from = pair.slice(0, sep);
    const to = pair.slice(sep + 1);
    const body = g[2];
    const mainD = /<path[^>]*\sd="([^"]+)"/.exec(body)?.[1] ?? "";
    const pathPts = samplePathD(mainD);
    const start = pathPts[0] ?? null;
    const pathEnd = pathPts[pathPts.length - 1] ?? null;
    // Arrowhead tip: the last `<path class="marker" ... d="M...">` (target
    // side markers come after start-side ones in flowchart's drawEdge).
    const markers = [...body.matchAll(/<path[^>]*class="marker"[^>]*>/g)].map((m) => m[0]);
    let tip = pathEnd;
    if (markers.length > 0) {
      const md = /\sd="([^"]*)"/.exec(markers[markers.length - 1])?.[1] ?? "";
      const mpts = samplePathD(md);
      if (mpts.length > 0) tip = mpts[0];
    } else {
      const md = /class="marker"[^>]*\scx="([^"]*)"[^>]*cy="([^"]*)"/.exec(body);
      if (md) tip = { x: Number(md[1]), y: Number(md[2]) };
    }
    out.push({ ast, pair, from, to, start, tip, pathEnd });
  }
  return out;
}
