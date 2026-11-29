import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  type AttachmentBox,
  type AttachmentDemand,
  type AttachmentObstacle,
  type AttachmentPoint,
  type AttachmentSegment,
  type PlannedDemandRoute,
} from "./circuit-attachment-types.js";
import {
  boxToBoxDistance,
  segmentBoundingBox,
  segmentToBoxDistance,
  segmentToSegmentDistance,
} from "./circuit-attachment-geometry.js";

const TOL = 1e-5;
const DEFAULT_CELL_MM = 4;

export interface PreparedObstacle {
  readonly index: number;
  readonly obstacle: AttachmentObstacle;
  readonly padMm: number;
  readonly expandedBox: AttachmentBox;
}

export interface ObstacleGrid {
  readonly prepared: readonly PreparedObstacle[];
  readonly cellMm: number;
  readonly cells: ReadonlyMap<string, readonly number[]>;
  readonly stamps: Int32Array;
  stamp: number;
}

export function boxesOverlap(a: AttachmentBox, b: AttachmentBox): boolean {
  return (
    a.left <= b.right + TOL &&
    a.right >= b.left - TOL &&
    a.top <= b.bottom + TOL &&
    a.bottom >= b.top - TOL
  );
}

export function unionBoxes(boxes: readonly AttachmentBox[]): AttachmentBox {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const b of boxes) {
    if (b.left < left) left = b.left;
    if (b.right > right) right = b.right;
    if (b.top < top) top = b.top;
    if (b.bottom > bottom) bottom = b.bottom;
  }
  if (!Number.isFinite(left)) return { left: 0, right: 0, top: 0, bottom: 0 };
  return { left, right, top, bottom };
}

export function prepareObstacles(
  obstacles: readonly AttachmentObstacle[],
): PreparedObstacle[] {
  const out: PreparedObstacle[] = [];
  for (const obstacle of obstacles) {
    const padMm = obstacle.halfStrokeMm + obstacle.clearanceMm;
    const base = obstacle.box
      ? obstacle.box
      : obstacle.segment
        ? segmentBoundingBox(obstacle.segment, 0)
        : undefined;
    if (!base) continue;
    out.push({
      index: out.length,
      obstacle,
      padMm,
      expandedBox: {
        left: base.left - padMm,
        right: base.right + padMm,
        top: base.top - padMm,
        bottom: base.bottom + padMm,
      },
    });
  }
  return out;
}

function cellRange(
  box: AttachmentBox,
  margin: number,
  cellMm: number,
): readonly [number, number, number, number] {
  return [
    Math.floor((box.left - margin) / cellMm),
    Math.floor((box.right + margin) / cellMm),
    Math.floor((box.top - margin) / cellMm),
    Math.floor((box.bottom + margin) / cellMm),
  ];
}

/** Deterministic uniform spatial grid for fixed attachment obstacles. */
export function buildObstacleGrid(
  prepared: readonly PreparedObstacle[],
  cellMm = DEFAULT_CELL_MM,
): ObstacleGrid {
  const cells = new Map<string, number[]>();
  for (const p of prepared) {
    const [x0, x1, y0, y1] = cellRange(p.expandedBox, 0, cellMm);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = `${cx},${cy}`;
        const bucket = cells.get(key);
        if (bucket) bucket.push(p.index);
        else cells.set(key, [p.index]);
      }
    }
  }
  return {
    prepared,
    cellMm,
    cells,
    stamps: new Int32Array(prepared.length),
    stamp: 0,
  };
}

/** Query every prepared obstacle whose expandedBox is within extraMargin of queryBox. */
export function queryObstacleGrid(
  grid: ObstacleGrid,
  queryBox: AttachmentBox,
  extraMargin = 0,
): PreparedObstacle[] {
  const mark = ++grid.stamp;
  const [x0, x1, y0, y1] = cellRange(queryBox, extraMargin, grid.cellMm);
  const out: PreparedObstacle[] = [];
  for (let cx = x0; cx <= x1; cx++) {
    for (let cy = y0; cy <= y1; cy++) {
      const bucket = grid.cells.get(`${cx},${cy}`);
      if (!bucket) continue;
      for (const idx of bucket) {
        if (grid.stamps[idx] === mark) continue;
        grid.stamps[idx] = mark;
        const item = grid.prepared[idx];
        if (item) out.push(item);
      }
    }
  }
  if (out.length > 1) out.sort((a, b) => a.index - b.index);
  return out;
}

export function obstaclePairDistance(
  a: AttachmentObstacle,
  b: AttachmentObstacle,
): number {
  if (a.box && b.box) return boxToBoxDistance(a.box, b.box);
  if (a.segment && b.box) return segmentToBoxDistance(a.segment, b.box);
  if (a.box && b.segment) return segmentToBoxDistance(b.segment, a.box);
  if (a.segment && b.segment)
    return segmentToSegmentDistance(a.segment, b.segment);
  return Infinity;
}

export function obstacleClearsMarks(
  candidate: AttachmentObstacle,
  marks: readonly AttachmentObstacle[],
): boolean {
  for (const mark of marks) {
    const req =
      candidate.halfStrokeMm + mark.halfStrokeMm + ATTACHMENT_EFFECTIVE_GAP_MM;
    if (obstaclePairDistance(candidate, mark) < req - TOL) return false;
  }
  return true;
}

export function rectEdgeObstacles(
  idPrefix: string,
  kind: AttachmentObstacle["kind"],
  rect: { x: number; y: number; width: number; height: number },
  halfStrokeMm: number,
  markOwner?: "contact" | "source",
): AttachmentObstacle[] {
  const corners: readonly AttachmentPoint[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x, y: rect.y },
  ];
  const out: AttachmentObstacle[] = [];
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1],
      b = corners[i];
    if (a && b)
      out.push({
        id: `${idPrefix}:e${i}`,
        kind,
        segment: [a, b],
        halfStrokeMm,
        clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
        ...(markOwner ? { markOwner } : {}),
      });
  }
  return out;
}

/** Verify every painted source/conversion mark primitive clears every contact's catalog ink. */
export function findSourceContactMarkConflict(
  obstacles: readonly AttachmentObstacle[],
): string | undefined {
  const sourceMarks = obstacles.filter((o) => o.markOwner === "source");
  if (!sourceMarks.length) return undefined;
  const contactMarks = obstacles.filter((o) => o.markOwner === "contact");
  if (!contactMarks.length) return undefined;
  for (const src of sourceMarks) {
    for (const contact of contactMarks) {
      const req =
        src.halfStrokeMm + contact.halfStrokeMm + ATTACHMENT_EFFECTIVE_GAP_MM;
      if (obstaclePairDistance(src, contact) < req - TOL)
        return `Source/conversion painted mark ${src.id} violates clearance against contact catalog ink ${contact.id}`;
    }
  }
  return undefined;
}

export function deduplicateVertices(
  vertices: readonly AttachmentPoint[],
): AttachmentPoint[] {
  const seen = new Set<string>();
  const out: AttachmentPoint[] = [];
  for (const pt of vertices) {
    const key = `${Math.round(pt.x * 1000)},${Math.round(pt.y * 1000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pt);
  }
  return out;
}

export interface SegmentOccurrence {
  readonly route: PlannedDemandRoute;
  readonly demand: AttachmentDemand;
  readonly segment: AttachmentSegment;
  readonly segIndex: number;
  readonly halfStrokeMm: number;
  readonly sweptBox: AttachmentBox;
}

export interface OriginOccurrenceGroup {
  readonly originKey: string;
  readonly bbox: AttachmentBox;
  readonly occurrences: readonly SegmentOccurrence[];
}

/** Deduplicate identical-geometry occurrences within one origin, preserving max paintOrder. */
export function deduplicateOriginOccurrences(
  occurrences: readonly SegmentOccurrence[],
): SegmentOccurrence[] {
  const byKey = new Map<string, SegmentOccurrence>();
  for (const occ of occurrences) {
    const [a, b] = occ.segment;
    const swap = a.x > b.x || (a.x === b.x && a.y > b.y);
    const p0 = swap ? b : a;
    const p1 = swap ? a : b;
    const bx = occ.sweptBox;
    const key = `${p0.x},${p0.y}|${p1.x},${p1.y}|${bx.left},${bx.right},${bx.top},${bx.bottom}`;
    const prev = byKey.get(key);
    if (!prev || occ.demand.paintOrder > prev.demand.paintOrder)
      byKey.set(key, occ);
  }
  return [...byKey.values()];
}

export function groupOccurrencesByOrigin(
  occurrences: readonly SegmentOccurrence[],
): OriginOccurrenceGroup[] {
  const byOrigin = new Map<string, SegmentOccurrence[]>();
  for (const occ of occurrences) {
    const list = byOrigin.get(occ.demand.originKey) ?? [];
    list.push(occ);
    byOrigin.set(occ.demand.originKey, list);
  }
  const groups: OriginOccurrenceGroup[] = [];
  for (const [originKey, list] of byOrigin) {
    const unique = deduplicateOriginOccurrences(list);
    groups.push({
      originKey,
      bbox: unionBoxes(unique.map((o) => o.sweptBox)),
      occurrences: unique,
    });
  }
  return groups;
}
