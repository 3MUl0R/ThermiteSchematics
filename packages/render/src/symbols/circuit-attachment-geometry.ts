import type {
  AttachmentBox,
  AttachmentPoint,
  AttachmentSegment,
  AttachmentSide,
} from "./circuit-attachment-types.js";

const EPS = 1e-6;

export interface UVPoint {
  readonly u: number;
  readonly v: number;
}

export interface UVBox {
  readonly uMin: number;
  readonly uMax: number;
  readonly vMin: number;
  readonly vMax: number;
}

export function roundCoord(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function roundPoint(point: AttachmentPoint): AttachmentPoint {
  return { x: roundCoord(point.x), y: roundCoord(point.y) };
}

export function toUV(point: AttachmentPoint, vertical: boolean): UVPoint {
  return vertical ? { u: point.x, v: point.y } : { u: point.y, v: point.x };
}

export function fromUV(point: UVPoint, vertical: boolean): AttachmentPoint {
  return vertical ? { x: point.u, y: point.v } : { x: point.v, y: point.u };
}

export function boxToUV(box: AttachmentBox, vertical: boolean): UVBox {
  return vertical
    ? { uMin: box.left, uMax: box.right, vMin: box.top, vMax: box.bottom }
    : { uMin: box.top, uMax: box.bottom, vMin: box.left, vMax: box.right };
}

export function isEntrySide(side: AttachmentSide, vertical: boolean): boolean {
  return vertical ? side === "NORTH" : side === "WEST";
}

export function isHorizontalSegment(seg: AttachmentSegment): boolean {
  return Math.abs(seg[0].y - seg[1].y) <= EPS;
}

export function isVerticalSegment(seg: AttachmentSegment): boolean {
  return Math.abs(seg[0].x - seg[1].x) <= EPS;
}

export function isOrthogonalSegment(seg: AttachmentSegment): boolean {
  return isHorizontalSegment(seg) || isVerticalSegment(seg);
}

export function segmentLength(seg: AttachmentSegment): number {
  return Math.hypot(seg[1].x - seg[0].x, seg[1].y - seg[0].y);
}

/** Collapse duplicate vertices and collinear intermediate points, preserving endpoints. */
export function canonicalizeOrthogonalPath(
  points: readonly AttachmentPoint[],
): AttachmentPoint[] {
  const deduped: AttachmentPoint[] = [];
  for (const pt of points) {
    const prev = deduped.at(-1);
    if (
      prev &&
      Math.abs(prev.x - pt.x) <= EPS &&
      Math.abs(prev.y - pt.y) <= EPS
    )
      continue;
    deduped.push(pt);
  }
  const out: AttachmentPoint[] = [];
  for (const pt of deduped) {
    while (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      if (!a || !b) break;
      const sameX = Math.abs(a.x - b.x) <= EPS && Math.abs(b.x - pt.x) <= EPS;
      const sameY = Math.abs(a.y - b.y) <= EPS && Math.abs(b.y - pt.y) <= EPS;
      if (sameX || sameY) out.pop();
      else break;
    }
    out.push(pt);
  }
  return out;
}

export function polylineSegments(
  points: readonly AttachmentPoint[],
): AttachmentSegment[] {
  const segments: AttachmentSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    if (Math.hypot(b.x - a.x, b.y - a.y) <= EPS) continue;
    segments.push([a, b]);
  }
  return segments;
}

export function segmentBoundingBox(
  seg: AttachmentSegment,
  halfWidth = 0,
): AttachmentBox {
  return {
    left: Math.min(seg[0].x, seg[1].x) - halfWidth,
    right: Math.max(seg[0].x, seg[1].x) + halfWidth,
    top: Math.min(seg[0].y, seg[1].y) - halfWidth,
    bottom: Math.max(seg[0].y, seg[1].y) + halfWidth,
  };
}

/** Exact swept ink rectangle for an orthogonal segment with butt caps and miter joins. */
export function sweptOrthogonalSegmentBox(
  seg: AttachmentSegment,
  halfStrokeMm: number,
  startIsBend: boolean,
  endIsBend: boolean,
): AttachmentBox {
  if (!isOrthogonalSegment(seg)) return segmentBoundingBox(seg, halfStrokeMm);
  const [a, b] = seg;
  if (isHorizontalSegment(seg)) {
    const aIsMin = a.x <= b.x;
    const minExt = (aIsMin ? startIsBend : endIsBend) ? halfStrokeMm : 0;
    const maxExt = (aIsMin ? endIsBend : startIsBend) ? halfStrokeMm : 0;
    return {
      left: Math.min(a.x, b.x) - minExt,
      right: Math.max(a.x, b.x) + maxExt,
      top: a.y - halfStrokeMm,
      bottom: a.y + halfStrokeMm,
    };
  }
  const aIsMin = a.y <= b.y;
  const minExt = (aIsMin ? startIsBend : endIsBend) ? halfStrokeMm : 0;
  const maxExt = (aIsMin ? endIsBend : startIsBend) ? halfStrokeMm : 0;
  return {
    left: a.x - halfStrokeMm,
    right: a.x + halfStrokeMm,
    top: Math.min(a.y, b.y) - minExt,
    bottom: Math.max(a.y, b.y) + maxExt,
  };
}

export function boxToBoxDistance(a: AttachmentBox, b: AttachmentBox): number {
  const dx = Math.max(a.left - b.right, b.left - a.right, 0);
  const dy = Math.max(a.top - b.bottom, b.top - a.bottom, 0);
  return Math.hypot(dx, dy);
}

export function pointToSegmentDistance(
  p: AttachmentPoint,
  a: AttachmentPoint,
  b: AttachmentPoint,
): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 <= EPS * EPS) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2),
  );
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function orient2d(
  a: AttachmentPoint,
  b: AttachmentPoint,
  c: AttachmentPoint,
): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(
  a: AttachmentPoint,
  b: AttachmentPoint,
  p: AttachmentPoint,
): boolean {
  return (
    p.x >= Math.min(a.x, b.x) - EPS &&
    p.x <= Math.max(a.x, b.x) + EPS &&
    p.y >= Math.min(a.y, b.y) - EPS &&
    p.y <= Math.max(a.y, b.y) + EPS
  );
}

export function segmentsIntersect(
  a1: AttachmentPoint,
  a2: AttachmentPoint,
  b1: AttachmentPoint,
  b2: AttachmentPoint,
): boolean {
  const d1 = orient2d(b1, b2, a1);
  const d2 = orient2d(b1, b2, a2);
  const d3 = orient2d(a1, a2, b1);
  const d4 = orient2d(a1, a2, b2);
  if (
    ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
    ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
  )
    return true;
  if (Math.abs(d1) <= EPS && onSegment(b1, b2, a1)) return true;
  if (Math.abs(d2) <= EPS && onSegment(b1, b2, a2)) return true;
  if (Math.abs(d3) <= EPS && onSegment(a1, a2, b1)) return true;
  if (Math.abs(d4) <= EPS && onSegment(a1, a2, b2)) return true;
  return false;
}

/** Exact Euclidean shortest distance between two finite 2D line segments. */
export function segmentToSegmentDistance(
  segA: AttachmentSegment,
  segB: AttachmentSegment,
): number {
  const [a1, a2] = segA;
  const [b1, b2] = segB;
  if (segmentsIntersect(a1, a2, b1, b2)) return 0;
  return Math.min(
    pointToSegmentDistance(a1, b1, b2),
    pointToSegmentDistance(a2, b1, b2),
    pointToSegmentDistance(b1, a1, a2),
    pointToSegmentDistance(b2, a1, a2),
  );
}

/** Exact Euclidean shortest distance between a finite segment and an axis-aligned box. */
export function segmentToBoxDistance(
  seg: AttachmentSegment,
  box: AttachmentBox,
): number {
  const [a, b] = seg;
  const inside = (p: AttachmentPoint) =>
    p.x >= box.left - EPS &&
    p.x <= box.right + EPS &&
    p.y >= box.top - EPS &&
    p.y <= box.bottom + EPS;
  if (inside(a) || inside(b)) return 0;
  const tl: AttachmentPoint = { x: box.left, y: box.top };
  const tr: AttachmentPoint = { x: box.right, y: box.top };
  const br: AttachmentPoint = { x: box.right, y: box.bottom };
  const bl: AttachmentPoint = { x: box.left, y: box.bottom };
  return Math.min(
    segmentToSegmentDistance(seg, [tl, tr]),
    segmentToSegmentDistance(seg, [tr, br]),
    segmentToSegmentDistance(seg, [br, bl]),
    segmentToSegmentDistance(seg, [bl, tl]),
  );
}

/** Strict interior intersection point of two perpendicular orthogonal segments. */
export function perpendicularInteriorIntersection(
  segA: AttachmentSegment,
  segB: AttachmentSegment,
  margin = 1e-4,
): AttachmentPoint | undefined {
  const aH = isHorizontalSegment(segA);
  const aV = isVerticalSegment(segA);
  const bH = isHorizontalSegment(segB);
  const bV = isVerticalSegment(segB);
  let horiz: AttachmentSegment;
  let vert: AttachmentSegment;
  if (aH && bV) {
    horiz = segA;
    vert = segB;
  } else if (aV && bH) {
    horiz = segB;
    vert = segA;
  } else return undefined;
  const y = horiz[0].y;
  const x = vert[0].x;
  const hMin = Math.min(horiz[0].x, horiz[1].x);
  const hMax = Math.max(horiz[0].x, horiz[1].x);
  const vMin = Math.min(vert[0].y, vert[1].y);
  const vMax = Math.max(vert[0].y, vert[1].y);
  if (
    x > hMin + margin &&
    x < hMax - margin &&
    y > vMin + margin &&
    y < vMax - margin
  )
    return { x, y };
  return undefined;
}
