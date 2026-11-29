import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  ATTACHMENT_LEGACY_HALO_MM,
  type AttachmentBox,
  type AttachmentCrossing,
  type AttachmentDemand,
  type AttachmentObstacle,
  type AttachmentPoint,
  type AttachmentSegment,
  type PlannedDemandRoute,
  type ValidationBudgetCounter,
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
  segmentLength,
  segmentToBoxDistance,
  sweptOrthogonalSegmentBox,
  toUV,
} from "./circuit-attachment-geometry.js";
import {
  boxesOverlap,
  buildObstacleGrid,
  findSourceContactMarkConflict,
  groupOccurrencesByOrigin,
  prepareObstacles,
  queryObstacleGrid,
  type ObstacleGrid,
  type OriginOccurrenceGroup,
  type PreparedObstacle,
  type SegmentOccurrence,
} from "./circuit-attachment-spatial.js";

export {
  buildObstacleGrid,
  deduplicateOriginOccurrences,
  findSourceContactMarkConflict,
  prepareObstacles,
  queryObstacleGrid,
  type ObstacleGrid,
  type OriginOccurrenceGroup,
  type PreparedObstacle,
  type SegmentOccurrence,
} from "./circuit-attachment-spatial.js";

const TOL = 1e-5;
const KNOCKOUT_OVERLAP_PAD_MM = 0.03;
const KNOCKOUT_CLEARANCE_MM = 0.04;

function consumeValidationOp(budget?: ValidationBudgetCounter): boolean {
  if (!budget) return true;
  if (budget.hit || ++budget.ops > budget.limit) {
    budget.hit = true;
    return false;
  }
  return true;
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
    obstacle.kind === "interface" &&
    obstacle.allowedOriginKey === demand.originKey &&
    (!obstacle.allowedNetId || obstacle.allowedNetId === demand.netId)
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

export function routeClearsPreparedObstacles(
  points: readonly AttachmentPoint[],
  halfStrokeMm: number,
  prepared: readonly PreparedObstacle[],
  demand: AttachmentDemand,
  vertical: boolean,
  budget?: ValidationBudgetCounter,
  grid?: ObstacleGrid,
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
    const candidates = grid ? queryObstacleGrid(grid, box, 0) : prepared;
    for (const p of candidates) {
      if (!consumeValidationOp(budget)) return "Validation budget exhausted";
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
  originOccs: readonly SegmentOccurrence[],
  pt: AttachmentPoint,
  horizontal: boolean,
  budget?: ValidationBudgetCounter,
): { order: number; occ: SegmentOccurrence } | undefined {
  let best: { order: number; occ: SegmentOccurrence } | undefined;
  for (const occ of originOccs) {
    if (!consumeValidationOp(budget)) return undefined;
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

interface CrossingEnv {
  readonly groups: readonly OriginOccurrenceGroup[];
  readonly byOrigin: ReadonlyMap<string, readonly SegmentOccurrence[]>;
  readonly vertices: ReadonlyMap<string, readonly AttachmentPoint[]>;
  readonly obstacleGrid: ObstacleGrid;
}

function knockoutClearsEnvironment(
  crossing: AttachmentCrossing,
  env: CrossingEnv,
  budget?: ValidationBudgetCounter,
): string | undefined {
  const { point: pt, knockoutBox, knockoutWidthMm } = crossing;
  const overHoriz = isHorizontalSegment(crossing.overSegment);
  for (const key of [crossing.overOriginKey, crossing.underOriginKey]) {
    const minDist =
      knockoutWidthMm / 2 +
      (key === crossing.overOriginKey
        ? KNOCKOUT_OVERLAP_PAD_MM
        : ATTACHMENT_EFFECTIVE_GAP_MM);
    for (const v of env.vertices.get(key) ?? []) {
      if (!consumeValidationOp(budget)) return "Validation budget exhausted";
      if (Math.hypot(v.x - pt.x, v.y - pt.y) < minDist - TOL)
        return `Crossing at (${pt.x},${pt.y}) too close to bend/tee/endpoint of ${key}`;
    }
  }
  for (const group of env.groups) {
    if (!consumeValidationOp(budget)) return "Validation budget exhausted";
    if (
      boxToBoxDistance(group.bbox, knockoutBox) >=
      KNOCKOUT_CLEARANCE_MM - TOL
    )
      continue;
    for (const occ of group.occurrences) {
      if (!consumeValidationOp(budget)) return "Validation budget exhausted";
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
  }
  const nearObs = queryObstacleGrid(
    env.obstacleGrid,
    knockoutBox,
    KNOCKOUT_CLEARANCE_MM,
  );
  for (const { obstacle: obs } of nearObs) {
    if (!consumeValidationOp(budget)) return "Validation budget exhausted";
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

function buildCrossingRecord(
  a: SegmentOccurrence,
  b: SegmentOccurrence,
  rpt: AttachmentPoint,
  byOrigin: ReadonlyMap<string, readonly SegmentOccurrence[]>,
  violations: string[],
  budget?: ValidationBudgetCounter,
): AttachmentCrossing | undefined {
  const lastA = maxPaintOrderAtPoint(
    byOrigin.get(a.demand.originKey) ?? [],
    rpt,
    isHorizontalSegment(a.segment),
    budget,
  );
  if (budget?.hit) return undefined;
  const lastB = maxPaintOrderAtPoint(
    byOrigin.get(b.demand.originKey) ?? [],
    rpt,
    isHorizontalSegment(b.segment),
    budget,
  );
  if (budget?.hit) return undefined;
  if (!lastA || !lastB || lastA.order === lastB.order) {
    violations.push(`Ambiguous crossing paint order at (${rpt.x},${rpt.y})`);
    return undefined;
  }
  const over = lastA.order > lastB.order ? lastA.occ : lastB.occ;
  const under = lastA.order > lastB.order ? lastB.occ : lastA.occ;
  return {
    point: rpt,
    underDemandId: under.demand.id,
    overDemandId: over.demand.id,
    underOriginKey: under.demand.originKey,
    overOriginKey: over.demand.originKey,
    underSegment: under.segment,
    overSegment: over.segment,
    overPaintOrder: over.demand.paintOrder,
    ...buildKnockout(
      rpt,
      over.segment,
      over.demand.reservedStrokeMm,
      under.demand.reservedStrokeMm,
    ),
  };
}

function resolvePairCrossing(
  a: SegmentOccurrence,
  b: SegmentOccurrence,
  env: CrossingEnv,
  seen: Map<string, AttachmentCrossing>,
  violations: string[],
  budget?: ValidationBudgetCounter,
): void {
  if (!consumeValidationOp(budget)) return;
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
  const crossing = buildCrossingRecord(
    a,
    b,
    rpt,
    env.byOrigin,
    violations,
    budget,
  );
  if (!crossing || budget?.hit) return;
  const envError = knockoutClearsEnvironment(crossing, env, budget);
  if (budget?.hit) return;
  if (envError) violations.push(envError);
  seen.set(key, crossing);
}

/** Plan and verify all isolated perpendicular distinct-origin crossings. */
export function planAttachmentCrossings(
  routes: readonly PlannedDemandRoute[],
  obstacles: readonly AttachmentObstacle[],
  budget?: ValidationBudgetCounter,
  obstacleGrid?: ObstacleGrid,
): CrossingPlanResult {
  const groups = groupOccurrencesByOrigin(buildRouteOccurrences(routes, false));
  const byOrigin = new Map(groups.map((g) => [g.originKey, g.occurrences]));
  const env: CrossingEnv = {
    groups,
    byOrigin,
    vertices: treeVerticesByOrigin(routes),
    obstacleGrid:
      obstacleGrid ?? buildObstacleGrid(prepareObstacles(obstacles)),
  };
  const seen = new Map<string, AttachmentCrossing>();
  const violations: string[] = [];
  for (let i = 0; i < groups.length && !budget?.hit; i++) {
    const ga = groups[i];
    if (!ga) continue;
    for (let j = i + 1; j < groups.length && !budget?.hit; j++) {
      const gb = groups[j];
      if (!gb) continue;
      if (!consumeValidationOp(budget)) break;
      if (
        boxToBoxDistance(ga.bbox, gb.bbox) >=
        ATTACHMENT_EFFECTIVE_GAP_MM - TOL
      )
        continue;
      for (const a of ga.occurrences) {
        for (const b of gb.occurrences) {
          if (budget?.hit) break;
          resolvePairCrossing(a, b, env, seen, violations, budget);
        }
      }
    }
  }
  if (budget?.hit) return { ok: false, crossings: [], violations };
  const crossings = [...seen.values()];
  for (let i = 0; i < crossings.length && !budget?.hit; i++) {
    const a = crossings[i];
    if (!a) continue;
    for (let j = i + 1; j < crossings.length; j++) {
      const b = crossings[j];
      if (!b) continue;
      if (!consumeValidationOp(budget)) break;
      if (
        boxToBoxDistance(a.knockoutBox, b.knockoutBox) <
        KNOCKOUT_CLEARANCE_MM - TOL
      )
        violations.push(
          `Overlapping crossing knockouts at (${a.point.x},${a.point.y}) and (${b.point.x},${b.point.y})`,
        );
    }
  }
  if (budget?.hit) return { ok: false, crossings: [], violations };
  return { ok: violations.length === 0, crossings, violations };
}

function knockoutsClearEachOther(
  added: readonly AttachmentCrossing[],
  placedCrossings: readonly AttachmentCrossing[],
  budget?: ValidationBudgetCounter,
): boolean {
  for (let i = 0; i < added.length; i++) {
    const a = added[i];
    if (!a) continue;
    for (const prev of placedCrossings) {
      if (!consumeValidationOp(budget)) return false;
      if (
        boxToBoxDistance(a.knockoutBox, prev.knockoutBox) <
        KNOCKOUT_CLEARANCE_MM - TOL
      )
        return false;
    }
    for (let j = i + 1; j < added.length; j++) {
      const b = added[j];
      if (!b) continue;
      if (!consumeValidationOp(budget)) return false;
      if (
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
  readonly candGroup: OriginOccurrenceGroup;
  readonly candVertices: readonly AttachmentPoint[];
  readonly placedGroups: readonly OriginOccurrenceGroup[];
  readonly placedVertices: ReadonlyMap<string, readonly AttachmentPoint[]>;
  readonly placedCrossings: readonly AttachmentCrossing[];
  readonly crossingOrigins?: ReadonlySet<string>;
  readonly obstacleGrid: ObstacleGrid;
  readonly budget: ValidationBudgetCounter;
}): readonly AttachmentCrossing[] | undefined {
  const {
    candGroup,
    candVertices,
    placedGroups,
    placedVertices,
    placedCrossings,
    crossingOrigins,
    obstacleGrid,
    budget,
  } = params;
  for (const existing of placedCrossings) {
    if (!consumeValidationOp(budget)) return undefined;
    if (
      boxToBoxDistance(candGroup.bbox, existing.knockoutBox) >=
      KNOCKOUT_CLEARANCE_MM - TOL
    )
      continue;
    for (const occ of candGroup.occurrences) {
      if (!consumeValidationOp(budget)) return undefined;
      if (
        boxToBoxDistance(occ.sweptBox, existing.knockoutBox) <
        KNOCKOUT_CLEARANCE_MM - TOL
      )
        return undefined;
    }
  }
  if (crossingOrigins && crossingOrigins.size === 0) return [];
  const allGroups = [...placedGroups, candGroup];
  const byOrigin = new Map(allGroups.map((g) => [g.originKey, g.occurrences]));
  const allVerts = new Map(placedVertices);
  allVerts.set(candGroup.originKey, candVertices);
  const env: CrossingEnv = {
    groups: allGroups,
    byOrigin,
    vertices: allVerts,
    obstacleGrid,
  };
  const seen = new Map<string, AttachmentCrossing>();
  const violations: string[] = [];
  for (const placed of placedGroups) {
    if (crossingOrigins && !crossingOrigins.has(placed.originKey)) continue;
    if (!consumeValidationOp(budget)) return undefined;
    if (
      boxToBoxDistance(candGroup.bbox, placed.bbox) >=
      ATTACHMENT_EFFECTIVE_GAP_MM - TOL
    )
      continue;
    for (const a of candGroup.occurrences) {
      for (const b of placed.occurrences) {
        resolvePairCrossing(a, b, env, seen, violations, budget);
        if (budget.hit || violations.length) return undefined;
      }
    }
  }
  const added = [...seen.values()];
  return knockoutsClearEachOther(added, placedCrossings, budget)
    ? added
    : undefined;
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
  obstacles: readonly AttachmentObstacle[],
  violations: string[],
): void {
  const counts = new Map<string, number>();
  for (const demand of demands)
    counts.set(demand.originKey, (counts.get(demand.originKey) ?? 0) + 1);
  for (const obs of obstacles)
    if (obs.kind === "interface" && obs.allowedOriginKey)
      counts.set(
        obs.allowedOriginKey,
        (counts.get(obs.allowedOriginKey) ?? 0) + 1,
      );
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

function validateLegacySeparation(
  routes: readonly PlannedDemandRoute[],
  violations: string[],
  budget?: ValidationBudgetCounter,
): void {
  const occs = buildRouteOccurrences(routes, true);
  for (let i = 0; i < occs.length && !budget?.hit; i++) {
    const a = occs[i];
    if (!a) continue;
    for (let j = i + 1; j < occs.length; j++) {
      const b = occs[j];
      if (!b || a.demand.originKey === b.demand.originKey) continue;
      if (!consumeValidationOp(budget)) break;
      if (
        boxToBoxDistance(a.sweptBox, b.sweptBox) <
        ATTACHMENT_EFFECTIVE_GAP_MM - TOL
      )
        violations.push(
          `Legacy separation violation between ${a.demand.id} and ${b.demand.id}`,
        );
    }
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
  readonly budget?: ValidationBudgetCounter;
  readonly obstacleGrid?: ObstacleGrid;
}): PlanValidationResult {
  const { demands, routes, obstacles, bounds, vertical, legacyMode, budget } =
    params;
  const violations: string[] = [];
  const markConflict = findSourceContactMarkConflict(obstacles);
  if (markConflict) violations.push(markConflict);
  const routable = demands.filter((d) => d.routable);
  if (routes.length !== routable.length)
    violations.push(`Expected ${routable.length} routes, got ${routes.length}`);
  validateSharedOriginCoverage(demands, routes, violations);
  const prepared = params.obstacleGrid?.prepared ?? prepareObstacles(obstacles);
  const grid = params.obstacleGrid ?? buildObstacleGrid(prepared);
  const seenIds = new Set<string>();
  for (const route of routes) {
    if (budget?.hit) break;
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
      budget,
      grid,
    );
    if (obsErr) violations.push(obsErr);
  }
  if (budget?.hit) return { ok: false, crossings: [], violations };
  if (legacyMode) {
    validateLegacySameOriginHalos(demands, obstacles, violations);
    validateLegacySeparation(routes, violations, budget);
    return {
      ok: !budget?.hit && violations.length === 0,
      crossings: [],
      violations,
    };
  }
  const crossingPlan = planAttachmentCrossings(routes, obstacles, budget, grid);
  violations.push(...crossingPlan.violations);
  return {
    ok: !budget?.hit && violations.length === 0,
    crossings: crossingPlan.crossings,
    violations,
  };
}
