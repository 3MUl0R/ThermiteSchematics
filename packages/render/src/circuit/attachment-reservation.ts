import type { ElectricalIr, IrFunction } from "@thermite/compiler";
import {
  attachmentPlanFingerprint,
  collectAttachmentDemands,
  collectAttachmentObstacles,
  isRoutableContactRow,
  type AttachmentCollectionInput,
} from "../symbols/circuit-attachment-plan.js";
import { assignAttachmentTracks } from "../symbols/circuit-attachment-tracks.js";
import {
  ATTACHMENT_TRACK_PITCH_MM,
  AttachmentCapacityError,
  type AttachmentCapacityFailure,
  type NodeAttachmentPlan,
} from "../symbols/circuit-attachment-types.js";
import { circuitTagReservation } from "../symbols/circuit-caption-reservation.js";
import { CIRCUIT_TAG_COLUMN_WIDTH } from "../symbols/circuit-relations.js";
import type { CircuitMark } from "../symbols/circuit.js";
import { circuitGraphPins } from "./layout-input.js";
import { rowInBodyTexts, rowMarkCenter } from "./node-symbols.js";
import type { DeviceNode, PhysicalConductor, Pin, Point } from "./types.js";

const MAX_GROWTH_TRIALS = 3;

export interface AttachmentReservationHooks {
  readonly key: (t: Pin["terminal"]) => string;
  readonly oneSidedFunction: (f: IrFunction, mark: CircuitMark) => boolean;
  readonly pinLabel: (p: Pin) => string;
  readonly channelLabelLines: (
    d: DeviceNode["device"],
    f: IrFunction,
    type: DeviceNode["type"],
    printable?: boolean,
  ) => string[];
  readonly mechanicalGangs: (
    node: DeviceNode,
    vertical: boolean,
    diagramCenterY: number,
  ) => { from: Point; to: Point; functions: IrFunction["id"][] }[];
}

export function nodeDiagramCenterY(node: DeviceNode): number {
  const verticalFooter =
    node.relationLabels.length * 3.1 +
    (node.boundary || node.relationLabels.length ? 5 : 0);
  return (node.height - verticalFooter) / 2;
}

/** Pre-layout lightest incident stroke per physical port, matching layout-drawing. */
export function preLayoutAttachmentWeights(
  nodes: readonly DeviceNode[],
  conductors: readonly PhysicalConductor[],
  key: AttachmentReservationHooks["key"],
): ReadonlyMap<string, number> {
  const weights = new Map<string, number>();
  const pins = circuitGraphPins([...nodes], key);
  for (const c of conductors) {
    const end0 = c.ends[0];
    const end1 = c.ends[1];
    if (!end0 || !end1) continue;
    let a = pins.get(key(end0));
    let b = pins.get(key(end1));
    if (!a || !b) continue;
    if (a.node.rank > b.node.rank) [a, b] = [b, a];
    const ap =
      a.pins.find((p) => p.side === "EAST" || p.side === "SOUTH") ?? a.pins[0];
    const bp =
      b.pins.find((p) => p.side === "WEST" || p.side === "NORTH") ?? b.pins[0];
    const stroke = c.jumper ? 0.55 : 0.32;
    for (const pin of [ap, bp]) {
      if (!pin) continue;
      weights.set(pin.id, Math.min(weights.get(pin.id) ?? Infinity, stroke));
    }
  }
  return weights;
}

export function buildNetIdByTerminal(
  ir: Readonly<ElectricalIr>,
  key: AttachmentReservationHooks["key"],
): ReadonlyMap<string, string> {
  return new Map(ir.indexes.netIdByTerminal.map((e) => [key(e.key), e.value]));
}

export function buildNodeCollectionInput(params: {
  readonly node: DeviceNode;
  readonly vertical: boolean;
  readonly hooks: AttachmentReservationHooks;
  readonly netIdByTerminal?: ReadonlyMap<string, string>;
  readonly weights?: ReadonlyMap<string, number>;
  readonly omitDesignation?: boolean;
  readonly splitLandingPorts?: ReadonlySet<string>;
  readonly includeBothNorthBaselines?: boolean;
  readonly reserveWorstCaseStroke?: boolean;
}): AttachmentCollectionInput {
  const { node, vertical, hooks } = params;
  const diagramCenterY = nodeDiagramCenterY(node);
  const centers = node.rows.map((row) =>
    rowMarkCenter(row, node, vertical, diagramCenterY),
  );
  const rowTexts = node.rows.flatMap((row) =>
    rowInBodyTexts(row, {
      node,
      vertical,
      diagramCenterY,
      key: hooks.key,
      channelLabelLines: hooks.channelLabelLines,
    }),
  );
  const gangs = hooks.mechanicalGangs(node, vertical, diagramCenterY);
  const pinById = new Map(node.pins.map((p) => [p.id, p]));
  return {
    node,
    centers,
    vertical,
    oneSided: hooks.oneSidedFunction,
    pinLabel: (pin) => {
      const full = pinById.get(pin.id);
      return full
        ? hooks.pinLabel(full)
        : `${pin.label ?? ""}${pin.outside ? ` [+${pin.outside}]` : ""}`;
    },
    ...(params.netIdByTerminal
      ? { netIdByTerminal: params.netIdByTerminal }
      : {}),
    ...(params.weights ? { weights: params.weights } : {}),
    ...(params.omitDesignation !== undefined
      ? { omitDesignation: params.omitDesignation }
      : {}),
    ...(params.splitLandingPorts
      ? { splitLandingPorts: params.splitLandingPorts }
      : {}),
    ...(params.includeBothNorthBaselines !== undefined
      ? { includeBothNorthBaselines: params.includeBothNorthBaselines }
      : {}),
    ...(params.reserveWorstCaseStroke !== undefined
      ? { reserveWorstCaseStroke: params.reserveWorstCaseStroke }
      : {}),
    gangs,
    rowTexts,
  };
}

function tryPlanBody(
  body: DeviceNode,
  vertical: boolean,
  hooks: AttachmentReservationHooks,
  netIdByTerminal: ReadonlyMap<string, string>,
  weights: ReadonlyMap<string, number>,
): { plan?: NodeAttachmentPlan; failure?: AttachmentCapacityFailure } {
  const input = buildNodeCollectionInput({
    node: body,
    vertical,
    hooks,
    netIdByTerminal,
    weights,
    includeBothNorthBaselines: true,
  });
  const demands = collectAttachmentDemands(input);
  const obstacles = collectAttachmentObstacles(input, demands);
  const fingerprint = attachmentPlanFingerprint(input);
  const result = assignAttachmentTracks({
    deviceUid: body.device.uid,
    designation: body.device.designation,
    fingerprint,
    width: body.width,
    height: body.height,
    vertical,
    centers: input.centers,
    demands,
    obstacles,
  });
  return result.kind === "ok" ? { plan: result } : { failure: result.failure };
}

function syncTagLaneAfterGrowth(node: DeviceNode, vertical: boolean): void {
  const tagLane = node.tagLane;
  if (!tagLane) return;
  const { body, plan } = tagLane;
  const tagSize = node.tagColumnCaptions.length
    ? {
        widthMm: Math.max(plan.widthMm, CIRCUIT_TAG_COLUMN_WIDTH),
        heightMm: plan.heightMm + node.tagColumnCaptions.length * 3.1 + 1,
      }
    : plan;
  const geometry = circuitTagReservation(
    body.width,
    body.height,
    tagSize,
    vertical,
  );
  tagLane.geometry = geometry;
  node.width = geometry.width;
  node.height = geometry.height;
  // Recompute outer pin coords from immutable inner body pins (no EAST/SOUTH shift).
  node.pins = body.pins.map((p) => ({
    ...p,
    x: p.side === "EAST" ? geometry.width : p.x + geometry.bodyX,
    y: p.side === "SOUTH" ? geometry.height : p.y + geometry.bodyY,
  }));
}

function growthIncrementMm(failure: AttachmentCapacityFailure): number {
  const deficit = Math.max(
    ATTACHMENT_TRACK_PITCH_MM,
    failure.requiredSpanMm - failure.availableSpanMm,
  );
  const pitched =
    Math.ceil(deficit / ATTACHMENT_TRACK_PITCH_MM) * ATTACHMENT_TRACK_PITCH_MM;
  return Math.round(Math.max(2, pitched) * 1000) / 1000;
}

/** Reserve verified contact-attachment plans on inner device bodies before ELK. */
export function reserveContactAttachments(
  nodes: readonly DeviceNode[],
  vertical: boolean,
  hooks: AttachmentReservationHooks,
  netIdByTerminal: ReadonlyMap<string, string>,
  weights: ReadonlyMap<string, number>,
): void {
  for (const node of nodes) {
    const body = node.tagLane ? node.tagLane.body : node;
    if (node.tagLane) delete node.attachmentPlan;
    if (!body.rows.some(isRoutableContactRow)) {
      delete body.attachmentPlan;
      continue;
    }
    const base = tryPlanBody(body, vertical, hooks, netIdByTerminal, weights);
    if (base.plan) {
      body.attachmentPlan = base.plan;
      continue;
    }
    const initialFailure = base.failure;
    if (!initialFailure || initialFailure.stage === "search-limit") {
      if (initialFailure) throw new AttachmentCapacityError(initialFailure);
      continue;
    }
    const step = growthIncrementMm(initialFailure);
    const origWidth = body.width;
    const origHeight = body.height;
    let solved = false;
    let lastFailure = initialFailure;
    for (let trial = 1; trial <= MAX_GROWTH_TRIALS; trial++) {
      // Expand only the non-pin-moving transverse axis (TTB right width / LTR bottom height).
      if (vertical)
        body.width = Math.round((origWidth + step * trial) * 1000) / 1000;
      else body.height = Math.round((origHeight + step * trial) * 1000) / 1000;
      const attempt = tryPlanBody(
        body,
        vertical,
        hooks,
        netIdByTerminal,
        weights,
      );
      if (attempt.plan) {
        body.attachmentPlan = attempt.plan;
        syncTagLaneAfterGrowth(node, vertical);
        solved = true;
        break;
      }
      if (attempt.failure) lastFailure = attempt.failure;
    }
    if (!solved) {
      body.width = origWidth;
      body.height = origHeight;
      throw new AttachmentCapacityError({ ...lastFailure, stage: "growth" });
    }
  }
}

export interface CircuitLayoutFailureContext {
  readonly deviceUid?: string;
  readonly message: string;
  readonly details: {
    readonly groupId: string;
    readonly functionKeys: readonly string[];
    readonly conductorKeys: readonly string[];
    readonly attachmentCapacity?: AttachmentCapacityFailure;
  };
}

/** Build the message, optional device identity, and structured details for a circuit layout failure. */
export function circuitLayoutFailureContext(
  ir: Readonly<ElectricalIr>,
  groupId: string,
  cause: unknown,
  fs: readonly IrFunction[],
  cs: readonly PhysicalConductor[],
): CircuitLayoutFailureContext {
  const designationByUid = new Map(
    ir.devices.map((d) => [d.uid, d.designation]),
  );
  const functionKeys = fs.map(
    (f) =>
      `${designationByUid.get(f.id.deviceUid) ?? f.id.deviceUid}/${f.id.functionKey}`,
  );
  const conductorKeys = cs.map((c) => c.name);
  const message =
    cause instanceof Error ? cause.message : "Circuit layout failed.";
  const capacity =
    cause instanceof AttachmentCapacityError ? cause.failure : undefined;
  return {
    ...(capacity ? { deviceUid: capacity.deviceUid } : {}),
    message: `${message} Selected keys: functions ${functionKeys.join(", ")}; conductors ${conductorKeys.join(", ") || "none"}.`,
    details: {
      groupId,
      functionKeys,
      conductorKeys,
      ...(capacity ? { attachmentCapacity: capacity } : {}),
    },
  };
}
