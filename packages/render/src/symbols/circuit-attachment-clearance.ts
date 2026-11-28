import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  ATTACHMENT_LEGACY_HALO_MM,
  type AttachmentBox,
  type AttachmentCrossing,
  type AttachmentDemand,
  type AttachmentObstacle,
  type AttachmentPoint,
  type AttachmentSegment,
  type AttachmentTree,
  type PlannedDemandRoute,
} from "./circuit-attachment-types.js";
import {
  boxToBoxDistance,
  canonicalizeOrthogonalPath,
  isEntrySide,
  isHorizontalSegment,
  isOrthogonalSegment,
  perpendicularInteriorIntersection,
  pointToSegmentDistance,
  polylineSegments,
  roundPoint,
  segmentBoundingBox,
  segmentLength,
  segmentToBoxDistance,
  sweptOrthogonalSegmentBox,
  toUV,
} from "./circuit-attachment-geometry.js";

const TOL = 1e-5;
const KNOCKOUT_OVERLAP_PAD_MM = 0.03;
const KNOCKOUT_CLEARANCE_MM = 0.04;

export interface SegmentOccurrence {
  readonly route: PlannedDemandRoute;
  readonly demand: AttachmentDemand;
  readonly segment: AttachmentSegment;
  readonly segIndex: number;
  readonly halfStrokeMm: number;
  readonly sweptBox: AttachmentBox;
}

export interface PreparedObstacle {
  readonly obstacle: AttachmentObstacle;
  readonly padMm: number;
  readonly expandedBox: AttachmentBox;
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

export interface CrossingPlanResult {
  readonly ok: boolean;
  readonly crossings: readonly AttachmentCrossing[];
  readonly violations: readonly string[];
}

export interface PlanValidationResult {
  readonly ok: boolean;
  readonly crossings: readonly AttachmentCrossing[];
  readonly violations: readonly string[];
}

function samePoint(a: AttachmentPoint, b: AttachmentPoint): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= 0.002;
}

function isOwnPinDepartureSegment(
  seg: AttachmentSegment,
  demand: AttachmentDemand,
  vertical: boolean,
): boolean {
  if (!samePoint(seg[0], demand.origin)) return false;
  const a = toUV(seg[0], vertical);
  const b = toUV(seg[1], vertical);
  if (Math.abs(a.u - b.u) > 0.002) return false;
  return isEntrySide(demand.originSide, vertical)
    ? b.v >= a.v - TOL
    : b.v <= a.v + TOL;
}

function isOwnTipLandingSegment(
  seg: AttachmentSegment,
  demand: AttachmentDemand,
  obstacleSeg: AttachmentSegment,
  vertical: boolean,
): boolean {
  if (!samePoint(seg[1], demand.target)) return false;
  if (
    pointToSegmentDistance(demand.target, obstacleSeg[0], obstacleSeg[1]) > 0.02
  )
    return false;
  const a = toUV(seg[0], vertical);
  const b = toUV(seg[1], vertical);
  if (Math.abs(a.u - b.u) > 0.002) return false;
  return isEntrySide(demand.targetSide, vertical)
    ? a.v <= b.v + TOL
    : a.v >= b.v - TOL;
}

function isOwnPinEnclosureEntry(
  seg: AttachmentSegment,
  demand: AttachmentDemand,
  obstacleSeg: AttachmentSegment,
  vertical: boolean,
): boolean {
  if (!isOwnPinDepartureSegment(seg, demand, vertical)) return false;
  if (
    pointToSegmentDistance(demand.origin, obstacleSeg[0], obstacleSeg[1]) > 0.02
  )
    return false;
  return isHorizontalSegment(seg) !== isHorizontalSegment(obstacleSeg);
}

/** Check whether a candidate segment's swept miter polygon clears one fixed obstacle. */
export function segmentClearsObstacle(
  seg: AttachmentSegment,
  halfStrokeMm: number,
  obstacle: AttachmentObstacle,
  demand: AttachmentDemand,
  vertical: boolean,
  sweptBox?: AttachmentBox,
): boolean {
  if (
    obstacle.kind === "pin-marker" &&
    obstacle.allowedOriginKey === demand.originKey &&
    isOwnPinDepartureSegment(seg, demand, vertical)
  )
    return true;
  if (
    obstacle.kind === "enclosure" &&
    obstacle.segment &&
    isOwnPinEnclosureEntry(seg, demand, obstacle.segment, vertical)
  )
    return true;
  if (
    obstacle.kind === "mark" &&
    obstacle.segment &&
    obstacle.allowedDemandIds?.includes(demand.id) &&
    isOwnTipLandingSegment(seg, demand, obstacle.segment, vertical)
  )
    return true;
  const box =
    sweptBox ?? sweptOrthogonalSegmentBox(seg, halfStrokeMm, false, false);
  const requiredGap = obstacle.halfStrokeMm + obstacle.clearanceMm - TOL;
  if (obstacle.box) return boxToBoxDistance(box, obstacle.box) >= requiredGap;
  if (obstacle.segment)
    return segmentToBoxDistance(obstacle.segment, box) >= requiredGap;
  return true;
}

function boxesOverlap(a: AttachmentBox, b: AttachmentBox): boolean {
  return (
    a.left <= b.right + TOL &&
    a.right >= b.left - TOL &&
    a.top <= b.bottom + TOL &&
    a.bottom >= b.top - TOL
  );
}

export function routeClearsPreparedObstacles(
  points: readonly AttachmentPoint[],
  halfStrokeMm: number,
  prepared: readonly PreparedObstacle[],
  demand: AttachmentDemand,
  vertical: boolean,
): string | undefined {
  const segs = polylineSegments(points);
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (!seg) continue;
    const box = sweptOrthogonalSegmentBox(
      seg,
      halfStrokeMm,
      i > 0,
      i < segs.length - 1,
    );
    for (const p of prepared) {
      if (!boxesOverlap(box, p.expandedBox)) continue;
      if (
        !segmentClearsObstacle(
          seg,
          halfStrokeMm,
          p.obstacle,
          demand,
          vertical,
          box,
        )
      )
        return `${demand.id} violates clearance against ${p.obstacle.id} (${p.obstacle.kind})`;
    }
  }
  return undefined;
}

export function routeClearsObstacles(
  points: readonly AttachmentPoint[],
  halfStrokeMm: number,
  obstacles: readonly AttachmentObstacle[],
  demand: AttachmentDemand,
  vertical: boolean,
): string | undefined {
  return routeClearsPreparedObstacles(
    points,
    halfStrokeMm,
    prepareObstacles(obstacles),
    demand,
    vertical,
  );
}

export function buildRouteOccurrences(
  routes: readonly PlannedDemandRoute[],
  legacyHalo = false,
): SegmentOccurrence[] {
  const list: SegmentOccurrence[] = [];
  for (const route of routes) {
    const halfStrokeMm = legacyHalo
      ? Math.max(route.demand.reservedStrokeMm, ATTACHMENT_LEGACY_HALO_MM) / 2
      : route.demand.reservedStrokeMm / 2;
    const segs = polylineSegments(route.points);
    for (let segIndex = 0; segIndex < segs.length; segIndex++) {
      const segment = segs[segIndex];
      if (!segment) continue;
      list.push({
        route,
        demand: route.demand,
        segment,
        segIndex,
        halfStrokeMm,
        sweptBox: sweptOrthogonalSegmentBox(
          segment,
          halfStrokeMm,
          segIndex > 0,
          segIndex < segs.length - 1,
        ),
      });
    }
  }
  return list;
}

function treeVerticesByOrigin(
  routes: readonly PlannedDemandRoute[],
): Map<string, AttachmentPoint[]> {
  const byOrigin = new Map<string, AttachmentPoint[]>();
  for (const route of routes) {
    const list = byOrigin.get(route.demand.originKey) ?? [];
    for (const pt of route.points) list.push(pt);
    byOrigin.set(route.demand.originKey, list);
  }
  return byOrigin;
}

function maxPaintOrderAtPoint(
  occurrences: readonly SegmentOccurrence[],
  originKey: string,
  pt: AttachmentPoint,
  horizontal: boolean,
): { order: number; occ: SegmentOccurrence } | undefined {
  let best: { order: number; occ: SegmentOccurrence } | undefined;
  for (const occ of occurrences) {
    if (occ.demand.originKey !== originKey) continue;
    if (isHorizontalSegment(occ.segment) !== horizontal) continue;
    if (pointToSegmentDistance(pt, occ.segment[0], occ.segment[1]) > 0.002)
      continue;
    if (!best || occ.demand.paintOrder > best.order)
      best = { order: occ.demand.paintOrder, occ };
  }
  return best;
}

function buildKnockout(
  pt: AttachmentPoint,
  overSeg: AttachmentSegment,
  overStroke: number,
  underStroke: number,
): {
  knockoutSegment: AttachmentSegment;
  knockoutWidthMm: number;
  knockoutBox: AttachmentBox;
} {
  const knockoutWidthMm =
    Math.round((overStroke + 2 * ATTACHMENT_EFFECTIVE_GAP_MM) * 1000) / 1000;
  const halfLen =
    Math.round((underStroke / 2 + KNOCKOUT_OVERLAP_PAD_MM) * 1000) / 1000;
  const halfW = knockoutWidthMm / 2;
  if (isHorizontalSegment(overSeg)) {
    const knockoutSegment: AttachmentSegment = [
      roundPoint({ x: pt.x - halfLen, y: pt.y }),
      roundPoint({ x: pt.x + halfLen, y: pt.y }),
    ];
    return {
      knockoutSegment,
      knockoutWidthMm,
      knockoutBox: {
        left: pt.x - halfLen,
        right: pt.x + halfLen,
        top: pt.y - halfW,
        bottom: pt.y + halfW,
      },
    };
  }
  const knockoutSegment: AttachmentSegment = [
    roundPoint({ x: pt.x, y: pt.y - halfLen }),
    roundPoint({ x: pt.x, y: pt.y + halfLen }),
  ];
  return {
    knockoutSegment,
    knockoutWidthMm,
    knockoutBox: {
      left: pt.x - halfW,
      right: pt.x + halfW,
      top: pt.y - halfLen,
      bottom: pt.y + halfLen,
    },
  };
}

function knockoutClearsEnvironment(
  crossing: AttachmentCrossing,
  occurrences: readonly SegmentOccurrence[],
  vertices: ReadonlyMap<string, readonly AttachmentPoint[]>,
  obstacles: readonly AttachmentObstacle[],
): string | undefined {
  const { point: pt, knockoutBox, knockoutWidthMm } = crossing;
  const overHoriz = isHorizontalSegment(crossing.overSegment);
  for (const key of [crossing.overOriginKey, crossing.underOriginKey]) {
    const minDist =
      knockoutWidthMm / 2 +
      (key === crossing.overOriginKey
        ? KNOCKOUT_OVERLAP_PAD_MM
        : ATTACHMENT_EFFECTIVE_GAP_MM);
    for (const v of vertices.get(key) ?? []) {
      if (Math.hypot(v.x - pt.x, v.y - pt.y) < minDist - TOL)
        return `Crossing at (${pt.x},${pt.y}) too close to bend/tee/endpoint of ${key}`;
    }
  }
  for (const occ of occurrences) {
    const isOverCollinear =
      occ.demand.originKey === crossing.overOriginKey &&
      isHorizontalSegment(occ.segment) === overHoriz &&
      pointToSegmentDistance(pt, occ.segment[0], occ.segment[1]) <= 0.002;
    const isUnderCollinear =
      occ.demand.originKey === crossing.underOriginKey &&
      isHorizontalSegment(occ.segment) !== overHoriz &&
      pointToSegmentDistance(pt, occ.segment[0], occ.segment[1]) <= 0.002;
    if (isOverCollinear || isUnderCollinear) continue;
    if (
      boxToBoxDistance(occ.sweptBox, knockoutBox) <
      KNOCKOUT_CLEARANCE_MM - TOL
    )
      return `Crossing knockout at (${pt.x},${pt.y}) clips ${occ.demand.id}`;
  }
  for (const obs of obstacles) {
    const pad =
      obs.kind === "terminal-label" || obs.kind === "row-text"
        ? obs.clearanceMm
        : obs.halfStrokeMm + KNOCKOUT_CLEARANCE_MM;
    const dist = obs.box
      ? boxToBoxDistance(knockoutBox, obs.box)
      : obs.segment
        ? segmentToBoxDistance(obs.segment, knockoutBox)
        : Infinity;
    if (dist < pad - TOL)
      return `Crossing knockout at (${pt.x},${pt.y}) violates ${obs.id}`;
  }
  return undefined;
}

function resolvePairCrossing(
  a: SegmentOccurrence,
  b: SegmentOccurrence,
  occurrences: readonly SegmentOccurrence[],
  vertices: ReadonlyMap<string, readonly AttachmentPoint[]>,
  obstacles: readonly AttachmentObstacle[],
  seen: Map<string, AttachmentCrossing>,
  violations: string[],
): void {
  if (
    boxToBoxDistance(a.sweptBox, b.sweptBox) >=
    ATTACHMENT_EFFECTIVE_GAP_MM - TOL
  )
    return;
  const pt = perpendicularInteriorIntersection(a.segment, b.segment);
  if (!pt) {
    violations.push(
      `Swept-stroke clearance violation between ${a.demand.id} and ${b.demand.id}`,
    );
    return;
  }
  const rpt = roundPoint(pt);
  const pairKey = [a.demand.originKey, b.demand.originKey].sort().join("|");
  const key = `${pairKey}@${rpt.x},${rpt.y}`;
  if (seen.has(key)) return;
  const lastA = maxPaintOrderAtPoint(
    occurrences,
    a.demand.originKey,
    rpt,
    isHorizontalSegment(a.segment),
  );
  const lastB = maxPaintOrderAtPoint(
    occurrences,
    b.demand.originKey,
    rpt,
    isHorizontalSegment(b.segment),
  );
  if (!lastA || !lastB || lastA.order === lastB.order) {
    violations.push(`Ambiguous crossing paint order at (${rpt.x},${rpt.y})`);
    return;
  }
  const over = lastA.order > lastB.order ? lastA.occ : lastB.occ;
  const under = lastA.order > lastB.order ? lastB.occ : lastA.occ;
  const ko = buildKnockout(
    rpt,
    over.segment,
    over.demand.reservedStrokeMm,
    under.demand.reservedStrokeMm,
  );
  const crossing: AttachmentCrossing = {
    point: rpt,
    underDemandId: under.demand.id,
    overDemandId: over.demand.id,
    underOriginKey: under.demand.originKey,
    overOriginKey: over.demand.originKey,
    underSegment: under.segment,
    overSegment: over.segment,
    overPaintOrder: over.demand.paintOrder,
    ...ko,
  };
  const envError = knockoutClearsEnvironment(
    crossing,
    occurrences,
    vertices,
    obstacles,
  );
  if (envError) violations.push(envError);
  seen.set(key, crossing);
}

/** Plan and verify all isolated perpendicular distinct-origin crossings. */
export function planAttachmentCrossings(
  routes: readonly PlannedDemandRoute[],
  obstacles: readonly AttachmentObstacle[],
): CrossingPlanResult {
  const occurrences = buildRouteOccurrences(routes, false);
  const vertices = treeVerticesByOrigin(routes);
  const seen = new Map<string, AttachmentCrossing>();
  const violations: string[] = [];
  for (let i = 0; i < occurrences.length; i++) {
    const a = occurrences[i];
    if (!a) continue;
    for (let j = i + 1; j < occurrences.length; j++) {
      const b = occurrences[j];
      if (!b || a.demand.originKey === b.demand.originKey) continue;
      resolvePairCrossing(
        a,
        b,
        occurrences,
        vertices,
        obstacles,
        seen,
        violations,
      );
    }
  }
  const crossings = [...seen.values()];
  for (let i = 0; i < crossings.length; i++) {
    const a = crossings[i];
    if (!a) continue;
    for (let j = i + 1; j < crossings.length; j++) {
      const b = crossings[j];
      if (!b) continue;
      if (
        boxToBoxDistance(a.knockoutBox, b.knockoutBox) <
        KNOCKOUT_CLEARANCE_MM - TOL
      )
        violations.push(
          `Overlapping crossing knockouts at (${a.point.x},${a.point.y}) and (${b.point.x},${b.point.y})`,
        );
    }
  }
  return { ok: violations.length === 0, crossings, violations };
}

function knockoutsClearEachOther(
  added: readonly AttachmentCrossing[],
  placedCrossings: readonly AttachmentCrossing[],
): boolean {
  for (let i = 0; i < added.length; i++) {
    const a = added[i];
    if (!a) continue;
    for (const prev of placedCrossings)
      if (
        boxToBoxDistance(a.knockoutBox, prev.knockoutBox) <
        KNOCKOUT_CLEARANCE_MM - TOL
      )
        return false;
    for (let j = i + 1; j < added.length; j++) {
      const b = added[j];
      if (
        b &&
        boxToBoxDistance(a.knockoutBox, b.knockoutBox) <
          KNOCKOUT_CLEARANCE_MM - TOL
      )
        return false;
    }
  }
  return true;
}

/** Incrementally validate new crossings when adding one complete origin group during search. */
export function validateIncrementalOriginCrossings(params: {
  readonly candOccs: readonly SegmentOccurrence[];
  readonly candOriginKey: string;
  readonly candVertices: readonly AttachmentPoint[];
  readonly placedOccs: readonly SegmentOccurrence[];
  readonly placedVertices: ReadonlyMap<string, readonly AttachmentPoint[]>;
  readonly placedCrossings: readonly AttachmentCrossing[];
  readonly obstacles: readonly AttachmentObstacle[];
  readonly budget: { ops: number; readonly limit: number; hit: boolean };
}): readonly AttachmentCrossing[] | undefined {
  const {
    candOccs,
    candOriginKey,
    candVertices,
    placedOccs,
    placedVertices,
    placedCrossings,
    obstacles,
    budget,
  } = params;
  for (const existing of placedCrossings) {
    for (const occ of candOccs) {
      if (++budget.ops > budget.limit) {
        budget.hit = true;
        return undefined;
      }
      if (
        boxToBoxDistance(occ.sweptBox, existing.knockoutBox) <
        KNOCKOUT_CLEARANCE_MM - TOL
      )
        return undefined;
    }
  }
  const allOccs = [...placedOccs, ...candOccs];
  const allVerts = new Map(placedVertices);
  allVerts.set(candOriginKey, candVertices);
  const seen = new Map<string, AttachmentCrossing>();
  const violations: string[] = [];
  for (const a of candOccs) {
    for (const b of placedOccs) {
      if (++budget.ops > budget.limit) {
        budget.hit = true;
        return undefined;
      }
      resolvePairCrossing(a, b, allOccs, allVerts, obstacles, seen, violations);
      if (violations.length) return undefined;
    }
  }
  const added = [...seen.values()];
  return knockoutsClearEachOther(added, placedCrossings) ? added : undefined;
}

function validateRouteBoundsAndShape(
  route: PlannedDemandRoute,
  bounds: AttachmentBox,
  violations: string[],
): void {
  const { demand, points } = route;
  if (points.length < 2) {
    violations.push(`${demand.id}: route has fewer than 2 points`);
    return;
  }
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return;
  if (!samePoint(first, demand.origin))
    violations.push(`${demand.id}: origin mismatch`);
  if (!samePoint(last, demand.target))
    violations.push(`${demand.id}: target mismatch`);
  const canonical = canonicalizeOrthogonalPath(points);
  if (canonical.length !== points.length)
    violations.push(`${demand.id}: non-canonical or zero-length segment`);
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y))
      violations.push(`${demand.id}: non-finite coordinate`);
    if (
      pt.x < bounds.left - TOL ||
      pt.x > bounds.right + TOL ||
      pt.y < bounds.top - TOL ||
      pt.y > bounds.bottom + TOL
    )
      violations.push(`${demand.id}: point (${pt.x},${pt.y}) outside bounds`);
  }
  for (const seg of polylineSegments(points)) {
    if (!isOrthogonalSegment(seg))
      violations.push(`${demand.id}: non-orthogonal segment`);
    if (segmentLength(seg) <= 1e-4)
      violations.push(`${demand.id}: degenerate segment`);
  }
}

function validateLegacySameOriginHalos(
  demands: readonly AttachmentDemand[],
  violations: string[],
): void {
  const counts = new Map<string, number>();
  for (const demand of demands)
    counts.set(demand.originKey, (counts.get(demand.originKey) ?? 0) + 1);
  for (const [originKey, count] of counts)
    if (count > 1)
      violations.push(
        `Legacy full-route halos risk notching shared physical common ${originKey}`,
      );
}

function validateSharedOriginCoverage(
  demands: readonly AttachmentDemand[],
  routes: readonly PlannedDemandRoute[],
  violations: string[],
): void {
  const unroutedOrigins = new Set(
    demands.filter((d) => !d.routable).map((d) => d.originKey),
  );
  for (const route of routes) {
    if (unroutedOrigins.has(route.demand.originKey))
      violations.push(
        `${route.demand.id}: shares physical origin ${route.demand.originKey} with an unrouted attachment`,
      );
  }
}

/** Independent end-to-end validator for rounded attachment plans and legacy safety. */
export function validateAttachmentPlan(params: {
  readonly demands: readonly AttachmentDemand[];
  readonly routes: readonly PlannedDemandRoute[];
  readonly obstacles: readonly AttachmentObstacle[];
  readonly bounds: AttachmentBox;
  readonly vertical: boolean;
  readonly legacyMode?: boolean;
}): PlanValidationResult {
  const { demands, routes, obstacles, bounds, vertical, legacyMode } = params;
  const violations: string[] = [];
  const routable = demands.filter((d) => d.routable);
  if (routes.length !== routable.length)
    violations.push(`Expected ${routable.length} routes, got ${routes.length}`);
  validateSharedOriginCoverage(demands, routes, violations);
  const prepared = prepareObstacles(obstacles);
  const seenIds = new Set<string>();
  for (const route of routes) {
    if (seenIds.has(route.demand.id))
      violations.push(`Duplicate route for ${route.demand.id}`);
    seenIds.add(route.demand.id);
    if (!legacyMode) validateRouteBoundsAndShape(route, bounds, violations);
    const halfStroke = legacyMode
      ? Math.max(route.demand.reservedStrokeMm, ATTACHMENT_LEGACY_HALO_MM) / 2
      : route.demand.reservedStrokeMm / 2;
    const obsErr = routeClearsPreparedObstacles(
      route.points,
      halfStroke,
      prepared,
      route.demand,
      vertical,
    );
    if (obsErr) violations.push(obsErr);
  }
  if (legacyMode) {
    validateLegacySameOriginHalos(demands, violations);
    const occs = buildRouteOccurrences(routes, true);
    for (let i = 0; i < occs.length; i++) {
      const a = occs[i];
      if (!a) continue;
      for (let j = i + 1; j < occs.length; j++) {
        const b = occs[j];
        if (!b || a.demand.originKey === b.demand.originKey) continue;
        if (
          boxToBoxDistance(a.sweptBox, b.sweptBox) <
          ATTACHMENT_EFFECTIVE_GAP_MM - TOL
        )
          violations.push(
            `Legacy separation violation between ${a.demand.id} and ${b.demand.id}`,
          );
      }
    }
    return { ok: violations.length === 0, crossings: [], violations };
  }
  const crossingPlan = planAttachmentCrossings(routes, obstacles);
  violations.push(...crossingPlan.violations);
  return {
    ok: violations.length === 0,
    crossings: crossingPlan.crossings,
    violations,
  };
}

/** Build deduplicated canonical tree segments per physical pin/terminal origin. */
export function buildAttachmentTrees(
  routes: readonly PlannedDemandRoute[],
): AttachmentTree[] {
  const byOrigin = new Map<string, PlannedDemandRoute[]>();
  for (const route of routes) {
    const list = byOrigin.get(route.demand.originKey) ?? [];
    list.push(route);
    byOrigin.set(route.demand.originKey, list);
  }
  const trees: AttachmentTree[] = [];
  for (const [originKey, list] of byOrigin) {
    const first = list[0];
    if (!first) continue;
    const segKeys = new Set<string>();
    const segments: AttachmentSegment[] = [];
    for (const route of list)
      for (const seg of polylineSegments(route.points)) {
        const key = `${seg[0].x},${seg[0].y}->${seg[1].x},${seg[1].y}`;
        if (segKeys.has(key)) continue;
        segKeys.add(key);
        segments.push(seg);
      }
    trees.push({
      originKey,
      pinId: first.demand.pinId,
      terminal: first.demand.terminal,
      terminalKey: first.demand.terminalKey,
      netId: first.demand.netId,
      origin: first.demand.origin,
      originSide: first.demand.originSide,
      demandIds: list.map((r) => r.demand.id),
      segments,
    });
  }
  return trees;
}

export function segmentBoxExpanded(
  seg: AttachmentSegment,
  pad: number,
): AttachmentBox {
  return segmentBoundingBox(seg, pad);
}
