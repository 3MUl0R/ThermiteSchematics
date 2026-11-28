import type {
  AttachmentBox,
  AttachmentDemand,
  AttachmentObstacle,
  AttachmentPoint,
  PlannedDemandRoute,
} from "./circuit-attachment-types.js";
import type { AttachmentBands } from "./circuit-attachment-bands.js";
import { routeClearsObstacles } from "./circuit-attachment-clearance.js";
import {
  canonicalizeOrthogonalPath,
  fromUV,
  isEntrySide,
  polylineSegments,
  roundPoint,
  segmentLength,
  toUV,
  type UVPoint,
} from "./circuit-attachment-geometry.js";

export interface OriginGroup {
  readonly originKey: string;
  readonly demands: readonly AttachmentDemand[];
  readonly straightOnly: boolean;
}

export interface CandidateTree {
  readonly originKey: string;
  readonly routes: readonly PlannedDemandRoute[];
  readonly bends: number;
  readonly length: number;
  readonly tieKey: string;
}

export interface CandidateContext {
  readonly bands: AttachmentBands;
  readonly obstacles: readonly AttachmentObstacle[];
  readonly bounds: AttachmentBox;
  readonly vertical: boolean;
  readonly budget: number;
}

function uvPathToPoints(
  uvs: readonly UVPoint[],
  vertical: boolean,
): AttachmentPoint[] {
  return canonicalizeOrthogonalPath(
    uvs.map((p) => roundPoint(fromUV(p, vertical))),
  );
}

function insideBounds(
  points: readonly AttachmentPoint[],
  bounds: AttachmentBox,
): boolean {
  for (const p of points)
    if (
      p.x < bounds.left - 1e-5 ||
      p.x > bounds.right + 1e-5 ||
      p.y < bounds.top - 1e-5 ||
      p.y > bounds.bottom + 1e-5
    )
      return false;
  return true;
}

function makeValidRoute(
  demand: AttachmentDemand,
  uvs: readonly UVPoint[],
  ctx: CandidateContext,
): PlannedDemandRoute | undefined {
  const points = uvPathToPoints(uvs, ctx.vertical);
  if (points.length < 2 || !insideBounds(points, ctx.bounds)) return undefined;
  const err = routeClearsObstacles(
    points,
    demand.reservedStrokeMm / 2,
    ctx.obstacles,
    demand,
    ctx.vertical,
  );
  if (err) return undefined;
  return { demand, points, legacySafe: false };
}

function buildCandidateTree(
  originKey: string,
  routes: readonly PlannedDemandRoute[],
): CandidateTree {
  const segSet = new Map<string, number>();
  let bends = 0;
  for (const r of routes) {
    bends += Math.max(0, r.points.length - 2);
    for (const seg of polylineSegments(r.points)) {
      const key = `${seg[0].x},${seg[0].y}->${seg[1].x},${seg[1].y}`;
      if (!segSet.has(key)) segSet.set(key, segmentLength(seg));
    }
  }
  let length = 0;
  for (const len of segSet.values()) length += len;
  const tieKey = routes
    .map((r) => r.points.map((p) => `${p.x},${p.y}`).join(";"))
    .join("|");
  return {
    originKey,
    routes,
    bends,
    length: Math.round(length * 1000) / 1000,
    tieKey,
  };
}

function mergedUnique(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (const v of [...a, ...b])
    if (out.every((x) => Math.abs(x - v) >= 0.02)) out.push(v);
  return out;
}

function sortedUChannels(
  bands: AttachmentBands,
  anchorU: number,
  targetUs: readonly number[],
): number[] {
  const meanTarget = targetUs.length
    ? targetUs.reduce((s, u) => s + u, 0) / targetUs.length
    : anchorU;
  const minSpan = Math.min(anchorU, meanTarget);
  const maxSpan = Math.max(anchorU, meanTarget);
  const betweenPenalty = (u: number) => (u >= minSpan && u <= maxSpan ? 0 : 1);
  const allGaps = bands.rowGapChannels.flatMap((ch) => ch.coords.slice(0, 2));
  const nearOrigin = [...allGaps].sort(
    (a, b) =>
      betweenPenalty(a) - betweenPenalty(b) ||
      Math.abs(a - anchorU) - Math.abs(b - anchorU) ||
      a - b,
  );
  const nearTarget = [...allGaps].sort(
    (a, b) =>
      betweenPenalty(a) - betweenPenalty(b) ||
      Math.abs(a - meanTarget) - Math.abs(b - meanTarget) ||
      a - b,
  );
  const interleaved: number[] = [];
  for (let i = 0; i < Math.max(nearOrigin.length, nearTarget.length); i++) {
    const a = nearOrigin[i];
    const b = nearTarget[i];
    if (a !== undefined) interleaved.push(a);
    if (b !== undefined) interleaved.push(b);
  }
  const outers = [
    ...bands.outerHighChannel.coords,
    ...bands.outerLowChannel.coords,
  ];
  return mergedUnique(interleaved, outers);
}

function isStraightDemand(
  demand: AttachmentDemand,
  vertical: boolean,
): boolean {
  if (demand.originSide !== demand.targetSide) return false;
  const o = toUV(demand.origin, vertical);
  const t = toUV(demand.target, vertical);
  return Math.abs(o.u - t.u) <= 0.002;
}

function addSameFaceDirectCandidates(
  originKey: string,
  straight: readonly PlannedDemandRoute[],
  bent: readonly AttachmentDemand[],
  ownVs: readonly number[],
  ctx: CandidateContext,
  out: Map<string, CandidateTree>,
): void {
  for (const vTrack of ownVs) {
    if (out.size >= ctx.budget) break;
    const routes: PlannedDemandRoute[] = [...straight];
    let ok = true;
    for (const d of bent) {
      const o = toUV(d.origin, ctx.vertical);
      const t = toUV(d.target, ctx.vertical);
      const r = makeValidRoute(
        d,
        [o, { u: o.u, v: vTrack }, { u: t.u, v: vTrack }, t],
        ctx,
      );
      if (!r) {
        ok = false;
        break;
      }
      routes.push(r);
    }
    if (!ok) continue;
    const tree = buildCandidateTree(originKey, routes);
    out.set(tree.tieKey, tree);
  }
}

function findDetourRoute(
  demand: AttachmentDemand,
  vOpp: number,
  ownVs: readonly number[],
  uOuts: readonly number[],
  uBacks: readonly number[],
  ctx: CandidateContext,
): PlannedDemandRoute | undefined {
  const o = toUV(demand.origin, ctx.vertical);
  const t = toUV(demand.target, ctx.vertical);
  for (const vStub of ownVs) {
    for (const uOut of uOuts) {
      for (const uBack of uBacks) {
        for (const vRet of ownVs) {
          const r = makeValidRoute(
            demand,
            [
              o,
              { u: o.u, v: vStub },
              { u: uOut, v: vStub },
              { u: uOut, v: vOpp },
              { u: uBack, v: vOpp },
              { u: uBack, v: vRet },
              { u: t.u, v: vRet },
              t,
            ],
            ctx,
          );
          if (r) return r;
        }
      }
    }
  }
  return undefined;
}

function addSameFaceDetourCandidates(
  originKey: string,
  straight: readonly PlannedDemandRoute[],
  bent: readonly AttachmentDemand[],
  ownVs: readonly number[],
  oppVs: readonly number[],
  ctx: CandidateContext,
  out: Map<string, CandidateTree>,
): void {
  const first = bent[0];
  if (!first) return;
  const o = toUV(first.origin, ctx.vertical);
  const uOuts = sortedUChannels(ctx.bands, o.u, [o.u]).slice(0, 6);
  const stubVs = ownVs.slice(0, 6);
  for (const vOpp of oppVs) {
    if (out.size >= ctx.budget) break;
    const routes: PlannedDemandRoute[] = [...straight];
    let ok = true;
    for (const d of bent) {
      const t = toUV(d.target, ctx.vertical);
      const uBacks = sortedUChannels(ctx.bands, t.u, [t.u]).slice(0, 6);
      const r = findDetourRoute(d, vOpp, stubVs, uOuts, uBacks, ctx);
      if (!r) {
        ok = false;
        break;
      }
      routes.push(r);
    }
    if (!ok) continue;
    const tree = buildCandidateTree(originKey, routes);
    out.set(tree.tieKey, tree);
  }
}

function buildCrossFaceTree(
  originKey: string,
  straight: readonly PlannedDemandRoute[],
  sameFaceBent: readonly AttachmentDemand[],
  crossFace: readonly AttachmentDemand[],
  vOwn: number,
  uCh: number,
  vOpp: number,
  ctx: CandidateContext,
): CandidateTree | undefined {
  const routes: PlannedDemandRoute[] = [...straight];
  for (const d of sameFaceBent) {
    const o = toUV(d.origin, ctx.vertical);
    const t = toUV(d.target, ctx.vertical);
    const r = makeValidRoute(
      d,
      [o, { u: o.u, v: vOwn }, { u: t.u, v: vOwn }, t],
      ctx,
    );
    if (!r) return undefined;
    routes.push(r);
  }
  for (const d of crossFace) {
    const o = toUV(d.origin, ctx.vertical);
    const t = toUV(d.target, ctx.vertical);
    const r = makeValidRoute(
      d,
      [
        o,
        { u: o.u, v: vOwn },
        { u: uCh, v: vOwn },
        { u: uCh, v: vOpp },
        { u: t.u, v: vOpp },
        t,
      ],
      ctx,
    );
    if (!r) return undefined;
    routes.push(r);
  }
  return buildCandidateTree(originKey, routes);
}

function addCrossFaceCandidates(
  originKey: string,
  straight: readonly PlannedDemandRoute[],
  sameFaceBent: readonly AttachmentDemand[],
  crossFace: readonly AttachmentDemand[],
  ownVs: readonly number[],
  oppVs: readonly number[],
  uChannels: readonly number[],
  ctx: CandidateContext,
  out: Map<string, CandidateTree>,
): void {
  const halfBudget = Math.max(1, Math.floor(ctx.budget / 2));
  // Pass 1: cover distinct vOpp slots (long run on opposite face).
  for (const vOpp of oppVs) {
    if (out.size >= halfBudget) break;
    let found = false;
    for (const uCh of uChannels) {
      for (const vOwn of ownVs) {
        const tree = buildCrossFaceTree(
          originKey,
          straight,
          sameFaceBent,
          crossFace,
          vOwn,
          uCh,
          vOpp,
          ctx,
        );
        if (!tree || out.has(tree.tieKey)) continue;
        out.set(tree.tieKey, tree);
        found = true;
        break;
      }
      if (found) break;
    }
  }
  // Pass 2: cover distinct vOwn slots (long run on origin face, crossing near target).
  const second = uChannels[1];
  const targetFirst =
    second !== undefined
      ? [second, ...uChannels.filter((_, i) => i !== 1)]
      : uChannels;
  for (const vOwn of ownVs) {
    if (out.size >= ctx.budget) break;
    let found = false;
    for (const uCh of targetFirst) {
      for (const vOpp of oppVs) {
        const tree = buildCrossFaceTree(
          originKey,
          straight,
          sameFaceBent,
          crossFace,
          vOwn,
          uCh,
          vOpp,
          ctx,
        );
        if (!tree || out.has(tree.tieKey)) continue;
        out.set(tree.tieKey, tree);
        found = true;
        break;
      }
      if (found) break;
    }
  }
}

function populateBentCandidates(
  originKey: string,
  first: AttachmentDemand,
  straightRoutes: readonly PlannedDemandRoute[],
  sameFaceBent: readonly AttachmentDemand[],
  crossFace: readonly AttachmentDemand[],
  ctx: CandidateContext,
): CandidateTree[] {
  const onEntry = isEntrySide(first.originSide, ctx.vertical);
  const ownVs = mergedUnique(
    onEntry ? ctx.bands.entryBand.coords : ctx.bands.exitBand.coords,
    onEntry ? ctx.bands.entryLocalVs : ctx.bands.exitLocalVs,
  );
  const oppVs = mergedUnique(
    onEntry ? ctx.bands.exitBand.coords : ctx.bands.entryBand.coords,
    onEntry ? ctx.bands.exitLocalVs : ctx.bands.entryLocalVs,
  );
  const out = new Map<string, CandidateTree>();
  if (crossFace.length) {
    const oU = toUV(first.origin, ctx.vertical).u;
    const tUs = crossFace.map((d) => toUV(d.target, ctx.vertical).u);
    addCrossFaceCandidates(
      originKey,
      straightRoutes,
      sameFaceBent,
      crossFace,
      ownVs,
      oppVs,
      sortedUChannels(ctx.bands, oU, tUs),
      ctx,
      out,
    );
  } else {
    addSameFaceDirectCandidates(
      originKey,
      straightRoutes,
      sameFaceBent,
      ownVs,
      ctx,
      out,
    );
    if (out.size < ctx.budget)
      addSameFaceDetourCandidates(
        originKey,
        straightRoutes,
        sameFaceBent,
        ownVs,
        oppVs,
        ctx,
        out,
      );
  }
  return [...out.values()].sort(
    (a, b) =>
      a.bends - b.bends ||
      a.length - b.length ||
      (a.tieKey < b.tieKey ? -1 : a.tieKey > b.tieKey ? 1 : 0),
  );
}

/** Generate up to ctx.budget deterministic, obstacle-free candidate trees for one origin. */
export function generateOriginCandidates(
  group: OriginGroup,
  ctx: CandidateContext,
): CandidateTree[] {
  const { originKey, demands } = group;
  const first = demands[0];
  if (!first) return [];
  const straightDemands = demands.filter((d) =>
    isStraightDemand(d, ctx.vertical),
  );
  const sameFaceBent = demands.filter(
    (d) => d.originSide === d.targetSide && !isStraightDemand(d, ctx.vertical),
  );
  const crossFace = demands.filter((d) => d.originSide !== d.targetSide);
  const straightRoutes: PlannedDemandRoute[] = [];
  for (const d of straightDemands) {
    const r = makeValidRoute(
      d,
      [toUV(d.origin, ctx.vertical), toUV(d.target, ctx.vertical)],
      ctx,
    );
    if (!r) return [];
    straightRoutes.push(r);
  }
  if (!sameFaceBent.length && !crossFace.length)
    return [buildCandidateTree(originKey, straightRoutes)];
  return populateBentCandidates(
    originKey,
    first,
    straightRoutes,
    sameFaceBent,
    crossFace,
    ctx,
  );
}
