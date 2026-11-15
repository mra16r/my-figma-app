// Box selection like Figma: anything the selection box touches is picked, not just
// what's fully inside it. Sections still need to be fully inside (so dragging across
// one doesn't grab it). Excalidraw is patched (scripts/patch-excalidraw.mjs, 16) to
// ask __mfaBoxTouches about each shape while box selecting.

import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

type Pt = [number, number];
type Box = [x1: number, y1: number, x2: number, y2: number];

const ELLIPSE_STEPS = 32;

/** The shape's outline in board coordinates (rotation included); closed = it has an inside. */
function outline(el: ExcalidrawElement): { pts: Pt[]; closed: boolean } {
  const { x, y, width: w, height: h } = el;
  let cx = x + w / 2;
  let cy = y + h / 2;
  let pts: Pt[];
  let closed = true;
  switch (el.type) {
    case "diamond":
      pts = [[cx, y], [x + w, cy], [cx, y + h], [x, cy]];
      break;
    case "ellipse":
      pts = Array.from({ length: ELLIPSE_STEPS }, (_, i): Pt => {
        const a = (i / ELLIPSE_STEPS) * 2 * Math.PI;
        return [cx + (w / 2) * Math.cos(a), cy + (h / 2) * Math.sin(a)];
      });
      break;
    case "line":
    case "arrow":
    case "freedraw": {
      pts = el.points.map(([px, py]): Pt => [x + px, y + py]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      // Lines that end where they start (triangles) have an inside; the rest are just strokes.
      const first = el.points[0];
      const last = el.points[el.points.length - 1];
      closed =
        el.type === "line" &&
        pts.length > 2 &&
        ((el as { polygon?: boolean }).polygon === true ||
          (Math.abs(first[0] - last[0]) < 1 && Math.abs(first[1] - last[1]) < 1));
      break;
    }
    default: // rectangles, sticky notes, text, images…
      pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  }
  if (el.angle) {
    const cos = Math.cos(el.angle);
    const sin = Math.sin(el.angle);
    pts = pts.map(([px, py]): Pt => {
      const dx = px - cx;
      const dy = py - cy;
      return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    });
  }
  return { pts, closed };
}

const inBox = ([px, py]: Pt, [x1, y1, x2, y2]: Box) => px >= x1 && px <= x2 && py >= y1 && py <= y2;

/** Whether the segment a–b crosses the box (Liang–Barsky clipping). */
function segmentHitsBox([ax, ay]: Pt, [bx, by]: Pt, [x1, y1, x2, y2]: Box): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - x1, x2 - ax, ay - y1, y2 - ay];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) {
      if (t > t1) return false;
      t0 = Math.max(t0, t);
    } else {
      if (t < t0) return false;
      t1 = Math.min(t1, t);
    }
  }
  return true;
}

function insidePolygon([px, py]: Pt, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether the selection box touches the shape; undefined = only when fully inside (sections). */
export function boxTouches(el: ExcalidrawElement, box: Box): boolean | undefined {
  if (el.type === "frame" || el.type === "magicframe") return undefined;
  const { pts, closed } = outline(el);
  if (pts.some((p) => inBox(p, box))) return true;
  const edges = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < edges; i++) if (segmentHitsBox(pts[i], pts[(i + 1) % pts.length], box)) return true;
  // The box is inside the shape, touching none of its edges.
  return closed && insidePolygon([box[0], box[1]], pts);
}

// Hook the patched Excalidraw looks for.
(globalThis as unknown as { __mfaBoxTouches?: typeof boxTouches }).__mfaBoxTouches = boxTouches;
