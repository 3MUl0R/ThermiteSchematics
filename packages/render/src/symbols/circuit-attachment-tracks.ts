import {
  ATTACHMENT_DEFAULT_ATTEMPT_BUDGET,
  ATTACHMENT_DEFAULT_CANDIDATE_BUDGET,
  ATTACHMENT_DEFAULT_SEARCH_BUDGET,
  ATTACHMENT_DEFAULT_VALIDATION_BUDGET,
  ATTACHMENT_EFFECTIVE_GAP_MM,
  ATTACHMENT_TRACK_PITCH_MM,
  type AttachmentBox,
  type AttachmentCapacityFailure,
  type AttachmentCrossing,
  type AttachmentDemand,
  type AttachmentExhaustedBudget,
  type AttachmentObstacle,
  type AttachmentObstacleKind,
  type AttachmentPlanResult,
  type AttachmentPoint,
  type AttachmentSearchBudgetKind,
  type AttachmentSegment,
  type AttachmentTree,
  type NodeAttachmentPlan,
  type PlannedDemandRoute,
  type ValidationBudgetCounter,
} from "./circuit-attachment-types.js";
import {
  buildAttachmentBands,
  type AttachmentBands,
} from "./circuit-attachment-bands.js";
import {
  generateOriginCandidates,
  type CandidateTree,
  type OriginGroup,
} from "./circuit-attachment-candidates.js";
import {
  buildObstacleGrid,
  findSourceContactMarkConflict,
  prepareObstacles,
  validateAttachmentPlan,
  validateIncrementalOriginCrossings,
  type ObstacleGrid,
  type OriginOccurrenceGroup,
} from "./circuit-attachment-clearance.js";
import {
  boxToBoxDistance,
  canonicalizeOrthogonalPath,
  isEntrySide,
  perpendicularInteriorIntersection,
  polylineSegments,
  roundCoord,
  roundPoint,
  toUV,
} from "./circuit-attachment-geometry.js";
import { circuitAttachmentPoints } from "./circuit.js";

export interface TrackAllocationInput {
  readonly deviceUid: string;
  readonly designation: string;
  readonly fingerprint: string;
  readonly width: number;
  readonly height: number;
  readonly vertical: boolean;
  readonly centers: readonly AttachmentPoint[];
  readonly demands: readonly AttachmentDemand[];
  readonly obstacles: readonly AttachmentObstacle[];
  readonly candidateBudget?: number;
  readonly candidateAttemptBudget?: number;
  readonly searchBudget?: number;
  readonly validationBudget?: number;
}

interface SearchState {
  readonly allowCrossings: boolean;
  readonly obstacleGrid: ObstacleGrid;
  readonly treeIds: ReadonlyMap<CandidateTree, number>;
  readonly treeCount: number;
  readonly pairCache: Map<number, number>;
  readonly searchBudget: number;
  readonly validationBudget: ValidationBudgetCounter;
  readonly candidateAttempts: number;
  candidatesExplored: number;
  backtracks: number;
  exhaustedBudget?: AttachmentExhaustedBudget;
  blockedGroup?: OriginGroup;
}

const BUDGET_LABELS: Readonly<Record<AttachmentSearchBudgetKind, string>> = {
  "candidate-attempts": "candidate attempts",
  "validation-operations": "validation operations",
  "search-assignments": "search assignments",
};

function recordBudgetHit(
  state: SearchState,
  kind: AttachmentSearchBudgetKind,
  limit: number,
): void {
  state.exhaustedBudget ??= { kind, limit };
}

interface IncrementalPlaced {
  readonly routes: PlannedDemandRoute[];
  readonly trees: CandidateTree[];
  readonly groups: OriginOccurrenceGroup[];
  readonly vertices: Map<string, readonly AttachmentPoint[]>;
  readonly crossings: AttachmentCrossing[];
}

const TOL = 1e-5;

function compareCodepoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildLegacyRoutes(
  demands: readonly AttachmentDemand[],
  width: number,
  height: number,
): PlannedDemandRoute[] {
  return demands
    .filter((d) => d.routable)
    .map((demand) => {
      const raw = circuitAttachmentPoints(
        { x: demand.origin.x, y: demand.origin.y, side: demand.originSide },
        demand.target,
        demand.targetSide,
        width,
        height,
      );
      const points = canonicalizeOrthogonalPath(
        raw.map(([x, y]) => roundPoint({ x, y })),
      );
      return { demand, points, legacySafe: true };
    });
}

function groupOriginsDeterministically(
  demands: readonly AttachmentDemand[],
  vertical: boolean,
): OriginGroup[] {
  const byOrigin = new Map<string, AttachmentDemand[]>();
  for (const demand of demands) {
    if (!demand.routable) continue;
    const list = byOrigin.get(demand.originKey) ?? [];
    list.push(demand);
    byOrigin.set(demand.originKey, list);
  }
  const groups: OriginGroup[] = [];
  for (const [originKey, list] of byOrigin) {
    const sortedDemands = [...list].sort(
      (a, b) => a.rowIndex - b.rowIndex || a.endIndex - b.endIndex,
    );
    const straightOnly =
      sortedDemands.length === 1 &&
      sortedDemands.every((d) => {
        if (d.originSide !== d.targetSide) return false;
        return (
          Math.abs(toUV(d.origin, vertical).u - toUV(d.target, vertical).u) <=
          0.002
        );
      });
    groups.push({ originKey, demands: sortedDemands, straightOnly });
  }
  return groups.sort((a, b) => {
    if (a.straightOnly !== b.straightOnly) return a.straightOnly ? -1 : 1;
    const da = a.demands[0];
    const db = b.demands[0];
    if (!da || !db) return 0;
    const ea = isEntrySide(da.originSide, vertical) ? 0 : 1;
    const eb = isEntrySide(db.originSide, vertical) ? 0 : 1;
    return (
      ea - eb ||
      toUV(da.origin, vertical).u - toUV(db.origin, vertical).u ||
      da.pinIndex - db.pinIndex ||
      compareCodepoints(da.terminalKey, db.terminalKey) ||
      da.rowIndex - db.rowIndex ||
      da.endIndex - db.endIndex
    );
  });
}

function consumeSearchValidationOp(state: SearchState): boolean {
  if (++state.validationBudget.ops <= state.validationBudget.limit) return true;
  state.validationBudget.hit = true;
  recordBudgetHit(state, "validation-operations", state.validationBudget.limit);
  return false;
}

function pairCrossingCount(
  a: CandidateTree,
  b: CandidateTree,
  state: SearchState,
): number {
  if (a.originKey === b.originKey) return 0;
  const idA = state.treeIds.get(a) ?? 0;
  const idB = state.treeIds.get(b) ?? 0;
  const key =
    idA < idB ? idA * state.treeCount + idB : idB * state.treeCount + idA;
  const cached = state.pairCache.get(key);
  if (cached !== undefined) {
    if (!consumeSearchValidationOp(state)) return -1;
    return cached;
  }
  if (!consumeSearchValidationOp(state)) return -1;
  if (boxToBoxDistance(a.bbox, b.bbox) >= ATTACHMENT_EFFECTIVE_GAP_MM - TOL) {
    state.pairCache.set(key, 0);
    return 0;
  }
  let crossings = 0;
  for (const sa of a.uniqueOccurrences) {
    for (const sb of b.uniqueOccurrences) {
      if (!consumeSearchValidationOp(state)) return -1;
      if (
        boxToBoxDistance(sa.sweptBox, sb.sweptBox) >=
        ATTACHMENT_EFFECTIVE_GAP_MM - TOL
      )
        continue;
      if (!state.allowCrossings) {
        state.pairCache.set(key, -1);
        return -1;
      }
      if (!perpendicularInteriorIntersection(sa.segment, sb.segment)) {
        state.pairCache.set(key, -1);
        return -1;
      }
      crossings++;
    }
  }
  state.pairCache.set(key, crossings);
  return crossings;
}

interface ScoredCandidate {
  readonly tree: CandidateTree;
  readonly crossings: number;
  readonly crossingOrigins: ReadonlySet<string>;
}

function scoreCandidates(
  raw: readonly CandidateTree[],
  placedTrees: readonly CandidateTree[],
  state: SearchState,
): ScoredCandidate[] {
  const scored: ScoredCandidate[] = [];
  for (const tree of raw) {
    if (state.exhaustedBudget) break;
    let crossings = 0;
    let ok = true;
    const crossingOrigins = new Set<string>();
    for (const prev of placedTrees) {
      const c = pairCrossingCount(tree, prev, state);
      if (c < 0) {
        ok = false;
        break;
      }
      if (c > 0) {
        crossings += c;
        crossingOrigins.add(prev.originKey);
      }
    }
    if (!ok) continue;
    scored.push({ tree, crossings, crossingOrigins });
  }
  return scored.sort(
    (a, b) =>
      a.crossings - b.crossings ||
      a.tree.bends - b.tree.bends ||
      a.tree.length - b.tree.length ||
      compareCodepoints(a.tree.tieKey, b.tree.tieKey),
  );
}

function pruneFutureDomains(
  tree: CandidateTree,
  nextIndex: number,
  groups: readonly OriginGroup[],
  domains: readonly (readonly CandidateTree[])[],
  state: SearchState,
): (readonly CandidateTree[])[] | undefined {
  const nextDomains = domains.slice();
  for (let k = nextIndex; k < groups.length; k++) {
    const filtered: CandidateTree[] = [];
    for (const cand of domains[k] ?? []) {
      const c = pairCrossingCount(tree, cand, state);
      if (state.exhaustedBudget) return undefined;
      if (c >= 0) filtered.push(cand);
    }
    if (!filtered.length) {
      const blocked = groups[k];
      if (!state.blockedGroup && blocked) state.blockedGroup = blocked;
      return undefined;
    }
    nextDomains[k] = filtered;
  }
  return nextDomains;
}

function tryPlaceTree(
  scored: ScoredCandidate,
  nextIndex: number,
  groups: readonly OriginGroup[],
  domains: readonly (readonly CandidateTree[])[],
  placed: IncrementalPlaced,
  state: SearchState,
): boolean {
  const { tree, crossingOrigins } = scored;
  const candGroup: OriginOccurrenceGroup = {
    originKey: tree.originKey,
    bbox: tree.bbox,
    occurrences: tree.uniqueOccurrences,
  };
  const addedCrossings = state.allowCrossings
    ? validateIncrementalOriginCrossings({
        candGroup,
        candVertices: tree.vertices,
        placedGroups: placed.groups,
        placedVertices: placed.vertices,
        placedCrossings: placed.crossings,
        crossingOrigins,
        obstacleGrid: state.obstacleGrid,
        budget: state.validationBudget,
      })
    : [];
  if (state.validationBudget.hit) {
    recordBudgetHit(
      state,
      "validation-operations",
      state.validationBudget.limit,
    );
    return false;
  }
  if (!addedCrossings) return false;
  const nextDomains = pruneFutureDomains(
    tree,
    nextIndex,
    groups,
    domains,
    state,
  );
  if (!nextDomains) return false;
  const rLen = placed.routes.length;
  const tLen = placed.trees.length;
  const gLen = placed.groups.length;
  const cLen = placed.crossings.length;
  placed.routes.push(...tree.routes);
  placed.trees.push(tree);
  placed.groups.push(candGroup);
  placed.vertices.set(tree.originKey, tree.vertices);
  placed.crossings.push(...addedCrossings);
  if (backtrackOrigins(nextIndex, groups, nextDomains, placed, state))
    return true;
  placed.routes.length = rLen;
  placed.trees.length = tLen;
  placed.groups.length = gLen;
  placed.vertices.delete(tree.originKey);
  placed.crossings.length = cLen;
  return false;
}

function backtrackOrigins(
  index: number,
  groups: readonly OriginGroup[],
  domains: readonly (readonly CandidateTree[])[],
  placed: IncrementalPlaced,
  state: SearchState,
): boolean {
  if (index >= groups.length) return true;
  if (state.validationBudget.hit) {
    recordBudgetHit(
      state,
      "validation-operations",
      state.validationBudget.limit,
    );
    return false;
  }
  if (state.candidatesExplored >= state.searchBudget) {
    recordBudgetHit(state, "search-assignments", state.searchBudget);
    return false;
  }
  const group = groups[index];
  if (!group) return true;
  const scored = scoreCandidates(domains[index] ?? [], placed.trees, state);
  if (state.exhaustedBudget) return false;
  if (!scored.length) state.blockedGroup = group;
  for (const item of scored) {
    if (++state.candidatesExplored > state.searchBudget) {
      recordBudgetHit(state, "search-assignments", state.searchBudget);
      return false;
    }
    if (tryPlaceTree(item, index + 1, groups, domains, placed, state))
      return true;
    if (state.exhaustedBudget) return false;
    state.backtracks++;
  }
  if (!state.blockedGroup) state.blockedGroup = group;
  return false;
}

function buildCapacityFailure(
  input: TrackAllocationInput,
  bands: AttachmentBands,
  groups: readonly OriginGroup[],
  state: SearchState,
): AttachmentCapacityFailure {
  const blocked = state.blockedGroup ?? groups.find((g) => !g.straightOnly);
  const targetDemands =
    blocked?.demands ?? input.demands.filter((d) => d.routable);
  const first = targetDemands[0];
  const needsCross = targetDemands.some((d) => d.originSide !== d.targetSide);
  const onEntry = first ? isEntrySide(first.originSide, input.vertical) : true;
  const band = needsCross
    ? bands.outerHighChannel.capacity < bands.exitBand.capacity
      ? bands.outerHighChannel
      : bands.exitBand
    : onEntry
      ? bands.entryBand
      : bands.exitBand;
  const requiredTracks = Math.max(
    1,
    groups.filter((g) => !g.straightOnly).length,
  );
  const requiredSpanMm = roundCoord(
    Math.max(0, requiredTracks - 1) * ATTACHMENT_TRACK_PITCH_MM,
  );
  const blockingObstacles = [
    ...new Set<AttachmentObstacleKind>(input.obstacles.map((o) => o.kind)),
  ].sort();
  const exhausted = state.exhaustedBudget;
  const stage = exhausted ? "search-limit" : "body";
  const label = first
    ? `terminal ${first.terminal.terminalKey} → ${first.functionKey} end ${first.endIndex + 1}`
    : "contact attachments";
  const flow = input.vertical ? "TTB" : "LTR";
  const reason = exhausted
    ? `${input.designation}: contact attachment ${BUDGET_LABELS[exhausted.kind]} budget (${exhausted.limit}) exhausted for ${label} (${flow} ${band.name}).`
    : `${input.designation}: no clear contact attachment track for ${label} (${flow} ${band.name}, ${requiredTracks} tracks needed, ${band.capacity} available, ${band.availableSpanMm} mm available vs ${requiredSpanMm} mm required).`;
  return {
    stage,
    deviceUid: input.deviceUid,
    designation: input.designation,
    demandIds: targetDemands.map((d) => d.id),
    terminalKeys: [
      ...new Set(targetDemands.map((d) => d.terminal.terminalKey)),
    ],
    functionKeys: [...new Set(targetDemands.map((d) => d.functionKey))],
    band: `${flow} ${band.name}`,
    clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    availableSpanMm: band.availableSpanMm,
    requiredSpanMm,
    availableTracks: band.capacity,
    requiredTracks,
    blockingObstacles,
    ...(exhausted ? { exhaustedBudget: exhausted } : {}),
    reason,
  };
}

function buildAttachmentTrees(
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

function finalizePlan(
  input: TrackAllocationInput,
  variant: NodeAttachmentPlan["variant"],
  routes: readonly PlannedDemandRoute[],
  bounds: AttachmentBox,
  metrics: NodeAttachmentPlan["metrics"],
  obstacleGrid: ObstacleGrid,
  validationBudget?: ValidationBudgetCounter,
): NodeAttachmentPlan | undefined {
  const orderedRoutes = [...routes].sort(
    (a, b) => a.demand.paintOrder - b.demand.paintOrder,
  );
  const check = validateAttachmentPlan({
    demands: input.demands,
    routes: orderedRoutes,
    obstacles: input.obstacles,
    bounds,
    vertical: input.vertical,
    legacyMode: variant === "legacy",
    obstacleGrid,
    ...(validationBudget ? { budget: validationBudget } : {}),
  });
  if (!check.ok) return undefined;
  const trees = buildAttachmentTrees(orderedRoutes);
  const captionSegments = trees.flatMap((t) => t.segments);
  return {
    kind: "ok",
    fingerprint: input.fingerprint,
    variant,
    demands: input.demands,
    routes: orderedRoutes,
    trees,
    crossings: check.crossings,
    captionSegments,
    metrics: validationBudget
      ? { ...metrics, validationOps: validationBudget.ops }
      : metrics,
  };
}

function indexCandidateTrees(
  groups: readonly OriginGroup[],
  candidatesByOrigin: ReadonlyMap<string, readonly CandidateTree[]>,
): {
  readonly domains: (readonly CandidateTree[])[];
  readonly treeIds: Map<CandidateTree, number>;
} {
  const treeIds = new Map<CandidateTree, number>();
  const domains: (readonly CandidateTree[])[] = [];
  for (const group of groups) {
    const cands = candidatesByOrigin.get(group.originKey) ?? [];
    domains.push(cands);
    for (const tree of cands) treeIds.set(tree, treeIds.size);
  }
  return { domains, treeIds };
}

function runTwoPhaseSearch(
  input: TrackAllocationInput,
  groups: readonly OriginGroup[],
  candidatesByOrigin: ReadonlyMap<string, readonly CandidateTree[]>,
  bounds: AttachmentBox,
  obstacleGrid: ObstacleGrid,
  searchBudget: number,
  validationLimit: number,
  candidateAttempts: number,
): { plan?: NodeAttachmentPlan; lastState: SearchState } {
  const { domains, treeIds } = indexCandidateTrees(groups, candidatesByOrigin);
  const emptyGroup = groups.find(
    (g) => (candidatesByOrigin.get(g.originKey)?.length ?? 0) === 0,
  );
  const makeState = (allowCrossings: boolean): SearchState => ({
    allowCrossings,
    obstacleGrid,
    treeIds,
    treeCount: Math.max(1, treeIds.size),
    pairCache: new Map(),
    searchBudget,
    validationBudget: { ops: 0, limit: validationLimit, hit: false },
    candidateAttempts,
    candidatesExplored: 0,
    backtracks: 0,
    ...(emptyGroup ? { blockedGroup: emptyGroup } : {}),
  });
  if (emptyGroup) return { lastState: makeState(true) };
  let lastState = makeState(false);
  for (const allowCrossings of [false, true]) {
    const state = makeState(allowCrossings);
    const placed: IncrementalPlaced = {
      routes: [],
      trees: [],
      groups: [],
      vertices: new Map(),
      crossings: [],
    };
    if (backtrackOrigins(0, groups, domains, placed, state)) {
      const plan = finalizePlan(
        input,
        "routed",
        placed.routes,
        bounds,
        {
          candidatesExplored: state.candidatesExplored,
          backtracks: state.backtracks,
          candidateAttempts,
          validationOps: state.validationBudget.ops,
        },
        obstacleGrid,
        state.validationBudget,
      );
      if (state.validationBudget.hit)
        recordBudgetHit(
          state,
          "validation-operations",
          state.validationBudget.limit,
        );
      if (plan) return { plan, lastState: state };
    }
    lastState = state;
  }
  return { lastState };
}

function generateAllOriginCandidates(
  input: TrackAllocationInput,
  groups: readonly OriginGroup[],
  bands: AttachmentBands,
  bounds: AttachmentBox,
  obstacleGrid: ObstacleGrid,
): {
  candidatesByOrigin: Map<string, readonly CandidateTree[]>;
  attempts: { count: number; total: number; limitHit: boolean };
} {
  const attempts = { count: 0, total: 0, limitHit: false };
  const candidatesByOrigin = new Map<string, readonly CandidateTree[]>();
  for (const group of groups)
    candidatesByOrigin.set(
      group.originKey,
      generateOriginCandidates(group, {
        bands,
        preparedObstacles: obstacleGrid.prepared,
        obstacleGrid,
        bounds,
        vertical: input.vertical,
        budget: input.candidateBudget ?? ATTACHMENT_DEFAULT_CANDIDATE_BUDGET,
        attemptBudget:
          input.candidateAttemptBudget ?? ATTACHMENT_DEFAULT_ATTEMPT_BUDGET,
        attempts,
      }),
    );
  return { candidatesByOrigin, attempts };
}

function buildSourceMarkConflictFailure(
  input: TrackAllocationInput,
  conflict: string,
): AttachmentCapacityFailure {
  const routable = input.demands.filter((d) => d.routable);
  const flow = input.vertical ? "TTB" : "LTR";
  const blockingObstacles = [
    ...new Set<AttachmentObstacleKind>(input.obstacles.map((o) => o.kind)),
  ].sort();
  return {
    stage: "body",
    deviceUid: input.deviceUid,
    designation: input.designation,
    demandIds: routable.map((d) => d.id),
    terminalKeys: [...new Set(routable.map((d) => d.terminal.terminalKey))],
    functionKeys: [...new Set(routable.map((d) => d.functionKey))],
    band: `${flow} mark-zone`,
    clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    availableSpanMm: 0,
    requiredSpanMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    availableTracks: 0,
    requiredTracks: Math.max(1, routable.length),
    blockingObstacles,
    reason: `${input.designation}: ${conflict} (${flow} mark-zone).`,
  };
}

const ZERO_METRICS: NodeAttachmentPlan["metrics"] = {
  candidatesExplored: 0,
  backtracks: 0,
  candidateAttempts: 0,
  validationOps: 0,
};

function emptyLegacyPlan(input: TrackAllocationInput): NodeAttachmentPlan {
  return {
    kind: "ok",
    fingerprint: input.fingerprint,
    variant: "legacy",
    demands: input.demands,
    routes: [],
    trees: [],
    crossings: [],
    captionSegments: [],
    metrics: ZERO_METRICS,
  };
}

/** Allocate verified contact-attachment tracks or return an atomic capacity failure. */
export function assignAttachmentTracks(
  input: TrackAllocationInput,
): AttachmentPlanResult {
  const bounds: AttachmentBox = {
    left: 0,
    right: Math.max(input.width, roundCoord(input.width)),
    top: 0,
    bottom: Math.max(input.height, roundCoord(input.height)),
  };
  const routable = input.demands.filter((d) => d.routable);
  if (!routable.length) return emptyLegacyPlan(input);
  const markConflict = findSourceContactMarkConflict(input.obstacles);
  if (markConflict)
    return {
      kind: "capacity-failure",
      failure: buildSourceMarkConflictFailure(input, markConflict),
    };
  const obstacleGrid = buildObstacleGrid(prepareObstacles(input.obstacles));
  const legacyRoutes = buildLegacyRoutes(
    input.demands,
    input.width,
    input.height,
  );
  const legacyPlan = finalizePlan(
    input,
    "legacy",
    legacyRoutes,
    bounds,
    ZERO_METRICS,
    obstacleGrid,
  );
  if (legacyPlan) return legacyPlan;
  const maxStroke = Math.max(...routable.map((d) => d.reservedStrokeMm));
  const bands = buildAttachmentBands({
    width: input.width,
    height: input.height,
    vertical: input.vertical,
    centers: input.centers,
    obstacles: input.obstacles,
    strokeMm: maxStroke,
  });
  const groups = groupOriginsDeterministically(input.demands, input.vertical);
  const { candidatesByOrigin, attempts } = generateAllOriginCandidates(
    input,
    groups,
    bands,
    bounds,
    obstacleGrid,
  );
  const attemptBudget =
    input.candidateAttemptBudget ?? ATTACHMENT_DEFAULT_ATTEMPT_BUDGET;
  const { plan, lastState } = runTwoPhaseSearch(
    input,
    groups,
    candidatesByOrigin,
    bounds,
    obstacleGrid,
    input.searchBudget ?? ATTACHMENT_DEFAULT_SEARCH_BUDGET,
    input.validationBudget ?? ATTACHMENT_DEFAULT_VALIDATION_BUDGET,
    attempts.total,
  );
  if (plan) return plan;
  if (attempts.limitHit && !lastState.exhaustedBudget)
    recordBudgetHit(lastState, "candidate-attempts", attemptBudget);
  return {
    kind: "capacity-failure",
    failure: buildCapacityFailure(input, bands, groups, lastState),
  };
}
