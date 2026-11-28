import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  ATTACHMENT_TRACK_PITCH_MM,
  type AttachmentBox,
  type AttachmentObstacle,
  type AttachmentPoint,
} from "./circuit-attachment-types.js";
import {
  boxToUV,
  roundCoord,
  segmentBoundingBox,
  toUV,
  type UVBox,
} from "./circuit-attachment-geometry.js";

export type Interval = readonly [number, number];

export interface BandSummary {
  readonly name: string;
  readonly axis: "u" | "v";
  readonly intervals: readonly Interval[];
  readonly capacity: number;
  readonly availableSpanMm: number;
  readonly coords: readonly number[];
}

export interface AttachmentBands {
  readonly uSpan: number;
  readonly vSpan: number;
  readonly markVMin: number;
  readonly markVMax: number;
  readonly rowUs: readonly number[];
  readonly entryBand: BandSummary;
  readonly exitBand: BandSummary;
  readonly entryLocalVs: readonly number[];
  readonly exitLocalVs: readonly number[];
  readonly rowGapChannels: readonly BandSummary[];
  readonly outerLowChannel: BandSummary;
  readonly outerHighChannel: BandSummary;
}

const EDGE_MARGIN_MM = 0.5;
const EPS = 1e-6;

/** Count complete pitch slots across disjoint legal centreline intervals. */
export function trackCapacity(
  intervals: readonly Interval[],
  pitch = ATTACHMENT_TRACK_PITCH_MM,
): number {
  let total = 0;
  for (const [lo, hi] of intervals) {
    if (hi + EPS < lo) continue;
    total += 1 + Math.floor((hi - lo + EPS) / pitch);
  }
  return total;
}

export function totalSpan(intervals: readonly Interval[]): number {
  let span = 0;
  for (const [lo, hi] of intervals) if (hi > lo) span += hi - lo;
  return roundCoord(span);
}

/** Subtract blocked intervals from an initial list of legal intervals. */
export function subtractIntervals(
  base: readonly Interval[],
  blocked: readonly Interval[],
): Interval[] {
  let current: Interval[] = base
    .filter(([lo, hi]) => hi + EPS >= lo)
    .map(([lo, hi]) => [lo, hi]);
  for (const [bLo, bHi] of blocked) {
    if (bHi <= bLo) continue;
    const next: Interval[] = [];
    for (const [lo, hi] of current) {
      if (bHi <= lo || bLo >= hi) {
        next.push([lo, hi]);
        continue;
      }
      if (bLo > lo + EPS) next.push([lo, bLo]);
      if (bHi < hi - EPS) next.push([bHi, hi]);
    }
    current = next;
  }
  return current.filter(([lo, hi]) => hi + EPS >= lo);
}

function dedupeCoords(values: readonly number[], minGap = 0.02): number[] {
  const out: number[] = [];
  for (const raw of values) {
    const v = roundCoord(raw);
    if (out.every((existing) => Math.abs(existing - v) >= minGap)) out.push(v);
  }
  return out;
}

/** Generate deterministic candidate track coordinates inside legal intervals. */
export function sampleIntervalCoords(
  intervals: readonly Interval[],
  strokeMm: number,
  preferHighToLow = false,
): number[] {
  const crossPitch =
    Math.ceil((strokeMm + 2 * ATTACHMENT_EFFECTIVE_GAP_MM + 0.045) * 100) / 100;
  const raw: number[] = [];
  const ordered = preferHighToLow ? [...intervals].reverse() : intervals;
  for (const [lo, hi] of ordered) {
    if (hi + EPS < lo) continue;
    const crossLo = Math.min(hi, lo + 0.18);
    const crossCount = 1 + Math.floor((hi - crossLo + EPS) / crossPitch);
    for (let i = 0; i < crossCount; i++) {
      const idx = preferHighToLow ? crossCount - 1 - i : i;
      raw.push(
        preferHighToLow ? hi - idx * crossPitch : crossLo + idx * crossPitch,
      );
    }
    const nomCount =
      1 + Math.floor((hi - lo + EPS) / ATTACHMENT_TRACK_PITCH_MM);
    for (let i = 0; i < nomCount; i++) {
      const idx = preferHighToLow ? nomCount - 1 - i : i;
      raw.push(
        preferHighToLow
          ? hi - idx * ATTACHMENT_TRACK_PITCH_MM
          : lo + idx * ATTACHMENT_TRACK_PITCH_MM,
      );
    }
    raw.push(
      (lo + hi) / 2,
      preferHighToLow ? hi : lo,
      preferHighToLow ? lo : hi,
    );
  }
  return dedupeCoords(raw);
}

function obstacleUVBox(
  obs: AttachmentObstacle,
  vertical: boolean,
): UVBox | undefined {
  if (obs.box) return boxToUV(obs.box, vertical);
  if (obs.segment) {
    const box: AttachmentBox = segmentBoundingBox(
      obs.segment,
      obs.halfStrokeMm,
    );
    return boxToUV(box, vertical);
  }
  return undefined;
}

function buildBand(
  name: string,
  axis: "u" | "v",
  intervals: readonly Interval[],
  strokeMm: number,
  preferHighToLow = false,
): BandSummary {
  return {
    name,
    axis,
    intervals,
    capacity: trackCapacity(intervals, ATTACHMENT_TRACK_PITCH_MM),
    availableSpanMm: totalSpan(intervals),
    coords: sampleIntervalCoords(intervals, strokeMm, preferHighToLow),
  };
}

function markVBounds(
  obstacles: readonly AttachmentObstacle[],
  vertical: boolean,
  vSpan: number,
): { markVMin: number; markVMax: number } {
  let markVMin = vSpan / 2 - 4;
  let markVMax = vSpan / 2 + 4;
  let found = false;
  for (const obs of obstacles) {
    if (obs.kind !== "mark" && obs.kind !== "mark-legend") continue;
    const uv = obstacleUVBox(obs, vertical);
    if (!uv) continue;
    if (!found) {
      markVMin = uv.vMin;
      markVMax = uv.vMax;
      found = true;
    } else {
      markVMin = Math.min(markVMin, uv.vMin);
      markVMax = Math.max(markVMax, uv.vMax);
    }
  }
  return { markVMin, markVMax };
}

function faceBandIntervals(
  vStart: number,
  vEnd: number,
  obstacles: readonly AttachmentObstacle[],
  vertical: boolean,
  halfStroke: number,
  excludeLabels = false,
): Interval[] {
  if (vEnd <= vStart) return [];
  const blocked: Interval[] = [];
  for (const obs of obstacles) {
    if (excludeLabels && obs.kind === "terminal-label") continue;
    if (excludeLabels && obs.kind === "pin-marker") continue;
    if (
      obs.kind === "mark" ||
      obs.kind === "non-contact-lead" ||
      obs.kind === "interface" ||
      obs.kind === "gang"
    )
      continue;
    const uv = obstacleUVBox(obs, vertical);
    if (!uv) continue;
    if (obs.kind === "enclosure" && uv.uMax - uv.uMin <= 1) continue;
    if (uv.vMax <= vStart - 1 || uv.vMin >= vEnd + 1) continue;
    const pad = halfStroke + (obs.box ? obs.halfStrokeMm : 0) + obs.clearanceMm;
    blocked.push([uv.vMin - pad, uv.vMax + pad]);
  }
  return subtractIntervals([[vStart, vEnd]], blocked);
}

function uChannelIntervals(
  uStart: number,
  uEnd: number,
  vLow: number,
  vHigh: number,
  obstacles: readonly AttachmentObstacle[],
  vertical: boolean,
  halfStroke: number,
): Interval[] {
  if (uEnd <= uStart) return [];
  const blocked: Interval[] = [];
  for (const obs of obstacles) {
    if (obs.kind === "pin-marker") continue;
    const uv = obstacleUVBox(obs, vertical);
    if (!uv) continue;
    if (obs.kind === "enclosure" && uv.vMax - uv.vMin <= 1) continue;
    if (uv.vMax < vLow || uv.vMin > vHigh) continue;
    const pad = halfStroke + (obs.box ? obs.halfStrokeMm : 0) + obs.clearanceMm;
    blocked.push([uv.uMin - pad, uv.uMax + pad]);
  }
  return subtractIntervals([[uStart, uEnd]], blocked);
}

function buildTransverseChannels(params: {
  readonly uSpan: number;
  readonly rowUs: readonly number[];
  readonly markVMin: number;
  readonly markVMax: number;
  readonly entryStart: number;
  readonly exitEnd: number;
  readonly obstacles: readonly AttachmentObstacle[];
  readonly vertical: boolean;
  readonly strokeMm: number;
}) {
  const {
    uSpan,
    rowUs,
    markVMin,
    markVMax,
    entryStart,
    exitEnd,
    obstacles,
    vertical,
    strokeMm,
  } = params;
  const halfStroke = strokeMm / 2;
  const rowGapChannels: BandSummary[] = [];
  for (let i = 1; i < rowUs.length; i++) {
    const lo = rowUs[i - 1];
    const hi = rowUs[i];
    if (lo === undefined || hi === undefined) continue;
    const ivs = uChannelIntervals(
      lo,
      hi,
      markVMin - 1.5,
      markVMax + 1.5,
      obstacles,
      vertical,
      halfStroke,
    );
    if (ivs.length)
      rowGapChannels.push(
        buildBand(`row-gap-${i - 1}-${i}`, "u", ivs, strokeMm),
      );
  }
  const firstU = rowUs[0] ?? uSpan / 2;
  const lastU = rowUs.at(-1) ?? uSpan / 2;
  const outerLow = uChannelIntervals(
    EDGE_MARGIN_MM + halfStroke,
    firstU,
    entryStart,
    exitEnd,
    obstacles,
    vertical,
    halfStroke,
  );
  const outerHigh = uChannelIntervals(
    lastU,
    uSpan - EDGE_MARGIN_MM - halfStroke,
    entryStart,
    exitEnd,
    obstacles,
    vertical,
    halfStroke,
  );
  return {
    rowGapChannels,
    outerLowChannel: buildBand("outer-low", "u", outerLow, strokeMm, true),
    outerHighChannel: buildBand("outer-high", "u", outerHigh, strokeMm, false),
  };
}

/** Build legal free track bands on both faces, row gaps and outer cross-side margins. */
export function buildAttachmentBands(params: {
  readonly width: number;
  readonly height: number;
  readonly vertical: boolean;
  readonly centers: readonly AttachmentPoint[];
  readonly obstacles: readonly AttachmentObstacle[];
  readonly strokeMm: number;
}): AttachmentBands {
  const { width, height, vertical, centers, obstacles, strokeMm } = params;
  const uSpan = vertical ? width : height;
  const vSpan = vertical ? height : width;
  const halfStroke = strokeMm / 2;
  const { markVMin, markVMax } = markVBounds(obstacles, vertical, vSpan);
  const rowUs = [
    ...new Set(centers.map((c) => roundCoord(toUV(c, vertical).u))),
  ].sort((a, b) => a - b);
  const vPad = halfStroke + ATTACHMENT_EFFECTIVE_GAP_MM;
  const entryStart = EDGE_MARGIN_MM + halfStroke;
  const entryEnd = markVMin - vPad;
  const exitStart = markVMax + vPad;
  const exitEnd = vSpan - EDGE_MARGIN_MM - halfStroke;
  const face = (lo: number, hi: number, noLabels = false) =>
    faceBandIntervals(lo, hi, obstacles, vertical, halfStroke, noLabels);
  const channels = buildTransverseChannels({
    uSpan,
    rowUs,
    markVMin,
    markVMax,
    entryStart,
    exitEnd,
    obstacles,
    vertical,
    strokeMm,
  });
  return {
    uSpan,
    vSpan,
    markVMin,
    markVMax,
    rowUs,
    entryBand: buildBand(
      "entry-band",
      "v",
      face(entryStart, entryEnd),
      strokeMm,
    ),
    exitBand: buildBand("exit-band", "v", face(exitStart, exitEnd), strokeMm),
    entryLocalVs: sampleIntervalCoords(
      face(entryStart, entryEnd, true),
      strokeMm,
      true,
    ),
    exitLocalVs: sampleIntervalCoords(
      face(exitStart, exitEnd, true),
      strokeMm,
      false,
    ),
    ...channels,
  };
}
