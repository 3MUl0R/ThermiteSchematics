import {
  ATTACHMENT_DEFAULT_CANDIDATE_BUDGET,
  ATTACHMENT_DEFAULT_SEARCH_BUDGET,
  ATTACHMENT_EFFECTIVE_GAP_MM,
  ATTACHMENT_TRACK_PITCH_MM,
  type AttachmentBox,
  type AttachmentCapacityFailure,
  type AttachmentDemand,
  type AttachmentObstacle,
  type AttachmentObstacleKind,
  type AttachmentPlanResult,
  type AttachmentPoint,
  type NodeAttachmentPlan,
  type PlannedDemandRoute,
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
  buildAttachmentTrees,
  planAttachmentCrossings,
  validateAttachmentPlan,
} from "./circuit-attachment-clearance.js";
import {
  canonicalizeOrthogonalPath,
  isEntrySide,
  perpendicularInteriorIntersection,
  polylineSegments,
  roundCoord,
  roundPoint,
  segmentToSegmentDistance,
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
  readonly searchBudget?: number;
}

interface SearchState {
  readonly allowCrossings: boolean;
  readonly obstacles: readonly AttachmentObstacle[];
  readonly searchBudget: number;
  candidatesExplored: number;
  backtracks: number;
  searchLimitHit: boolean;
  blockedGroup?: OriginGroup;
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

function pairCompatible(
  cand: CandidateTree,
  placed: readonly PlannedDemandRoute[],
  allowCrossings: boolean,
): { ok: boolean; crossingCount: number } {
  let crossingCount = 0;
  for (const routeA of cand.routes) {
    const segsA = polylineSegments(routeA.points);
    const halfA = routeA.demand.reservedStrokeMm / 2;
    for (const routeB of placed) {
      if (routeA.demand.originKey === routeB.demand.originKey) continue;
      const halfB = routeB.demand.reservedStrokeMm / 2;
      const need = halfA + halfB + ATTACHMENT_EFFECTIVE_GAP_MM - TOL;
      for (const segA of segsA) {
        for (const segB of polylineSegments(routeB.points)) {
          if (segmentToSegmentDistance(segA, segB) >= need) continue;
          if (!allowCrossings) return { ok: false, crossingCount };
          if (!perpendicularInteriorIntersection(segA, segB))
            return { ok: false, crossingCount };
          crossingCount++;
        }
      }
    }
  }
  return { ok: true, crossingCount };
}

function backtrackOrigins(
  index: number,
  groups: readonly OriginGroup[],
  candidatesByOrigin: ReadonlyMap<string, readonly CandidateTree[]>,
  placed: PlannedDemandRoute[],
  state: SearchState,
): boolean {
  if (index >= groups.length) return true;
  if (state.candidatesExplored >= state.searchBudget) {
    state.searchLimitHit = true;
    return false;
  }
  const group = groups[index];
  if (!group) return true;
  const raw = candidatesByOrigin.get(group.originKey) ?? [];
  const scored: { tree: CandidateTree; crossings: number }[] = [];
  for (const tree of raw) {
    const check = pairCompatible(tree, placed, state.allowCrossings);
    if (!check.ok) continue;
    scored.push({ tree, crossings: check.crossingCount });
  }
  scored.sort(
    (a, b) =>
      a.crossings - b.crossings ||
      a.tree.bends - b.tree.bends ||
      a.tree.length - b.tree.length ||
      compareCodepoints(a.tree.tieKey, b.tree.tieKey),
  );
  if (!scored.length) state.blockedGroup = group;
  for (const { tree } of scored) {
    state.candidatesExplored++;
    if (state.candidatesExplored > state.searchBudget) {
      state.searchLimitHit = true;
      return false;
    }
    const startLen = placed.length;
    placed.push(...tree.routes);
    const crossingCheck =
      !state.allowCrossings ||
      planAttachmentCrossings(placed, state.obstacles).ok;
    if (
      crossingCheck &&
      backtrackOrigins(index + 1, groups, candidatesByOrigin, placed, state)
    )
      return true;
    placed.length = startLen;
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
  const stage = state.searchLimitHit ? "search-limit" : "body";
  const label = first
    ? `terminal ${first.terminal.terminalKey} → ${first.functionKey} end ${first.endIndex + 1}`
    : "contact attachments";
  const flow = input.vertical ? "TTB" : "LTR";
  const reason = state.searchLimitHit
    ? `${input.designation}: contact attachment search budget (${state.searchBudget}) exhausted for ${label} (${flow} ${band.name}).`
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
    reason,
  };
}

function finalizePlan(
  input: TrackAllocationInput,
  variant: NodeAttachmentPlan["variant"],
  routes: readonly PlannedDemandRoute[],
  bounds: AttachmentBox,
  metrics: NodeAttachmentPlan["metrics"],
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
    metrics,
  };
}

function runTwoPhaseSearch(
  input: TrackAllocationInput,
  groups: readonly OriginGroup[],
  candidatesByOrigin: ReadonlyMap<string, readonly CandidateTree[]>,
  bounds: AttachmentBox,
  searchBudget: number,
): { plan?: NodeAttachmentPlan; lastState: SearchState } {
  let lastState: SearchState = {
    allowCrossings: false,
    obstacles: input.obstacles,
    searchBudget,
    candidatesExplored: 0,
    backtracks: 0,
    searchLimitHit: false,
  };
  for (const allowCrossings of [false, true]) {
    const state: SearchState = {
      allowCrossings,
      obstacles: input.obstacles,
      searchBudget,
      candidatesExplored: 0,
      backtracks: 0,
      searchLimitHit: false,
    };
    const placed: PlannedDemandRoute[] = [];
    if (backtrackOrigins(0, groups, candidatesByOrigin, placed, state)) {
      const plan = finalizePlan(input, "routed", placed, bounds, {
        candidatesExplored: state.candidatesExplored,
        backtracks: state.backtracks,
      });
      if (plan) return { plan, lastState: state };
    }
    lastState = state;
  }
  return { lastState };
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
  if (!routable.length)
    return {
      kind: "ok",
      fingerprint: input.fingerprint,
      variant: "legacy",
      demands: input.demands,
      routes: [],
      trees: [],
      crossings: [],
      captionSegments: [],
      metrics: { candidatesExplored: 0, backtracks: 0 },
    };
  const legacyRoutes = buildLegacyRoutes(
    input.demands,
    input.width,
    input.height,
  );
  const legacyPlan = finalizePlan(input, "legacy", legacyRoutes, bounds, {
    candidatesExplored: 0,
    backtracks: 0,
  });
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
  const candidateBudget =
    input.candidateBudget ?? ATTACHMENT_DEFAULT_CANDIDATE_BUDGET;
  const searchBudget = input.searchBudget ?? ATTACHMENT_DEFAULT_SEARCH_BUDGET;
  const candidatesByOrigin = new Map<string, readonly CandidateTree[]>();
  for (const group of groups)
    candidatesByOrigin.set(
      group.originKey,
      generateOriginCandidates(group, {
        bands,
        obstacles: input.obstacles,
        bounds,
        vertical: input.vertical,
        budget: candidateBudget,
      }),
    );
  const { plan, lastState } = runTwoPhaseSearch(
    input,
    groups,
    candidatesByOrigin,
    bounds,
    searchBudget,
  );
  if (plan) return plan;
  return {
    kind: "capacity-failure",
    failure: buildCapacityFailure(input, bands, groups, lastState),
  };
}
