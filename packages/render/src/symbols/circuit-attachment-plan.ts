import type { IrFunction, TerminalId } from "@thermite/compiler";
import { required } from "../presentation/util.js";
import { printableTextInkMetrics } from "../text-metrics.js";
import {
  terminalAttachmentStroke,
  UNSELECTED_ATTACHMENT_STROKE_MM,
} from "./attachment-stroke.js";
import { captionInk } from "./caption-ink.js";
import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  ATTACHMENT_EFFECTIVE_LABEL_CLEARANCE_MM,
  ATTACHMENT_LEGACY_HALO_MM,
  ATTACHMENT_MAX_STROKE_MM,
  ATTACHMENT_PIN_MARKER_RADIUS_MM,
  type AttachmentBox,
  type AttachmentDemand,
  type AttachmentObstacle,
  type AttachmentPoint,
  type AttachmentSegment,
  type AttachmentSide,
  type NodeAttachmentPlan,
} from "./circuit-attachment-types.js";
import {
  conversionQualifierSpan,
  interfaceLeadTip,
  interfaceOutlineRect,
  usesCircuitInterface,
} from "./circuit-interface.js";
import { circuitMarkLegendInk, circuitMarkSegments } from "./circuit-mark.js";
import { ownerExtraSegments, type InkOwner } from "./circuit-owner-ink.js";
import { TERMINAL_TEXT_SIZE } from "./circuit-text.js";
import {
  circuitAttachmentPoints,
  circuitMotorLeadSegments,
  type CircuitMark,
} from "./circuit.js";
import { PRINTABLE_SYMBOL_POLICY } from "./printable-policy.js";

const MARK_SCALE = 0.666667;
const MARK_HALF_STROKE_MM =
  (PRINTABLE_SYMBOL_POLICY.conductorStrokeMm * MARK_SCALE) / 2;
const LATERAL_LABEL_INSET_MM = 1.5;

export interface AttachmentPinLike {
  readonly id: string;
  readonly terminal: TerminalId;
  readonly x: number;
  readonly y: number;
  readonly side: AttachmentSide;
  readonly label?: string;
  readonly outside?: number;
  readonly omitLabel?: boolean;
}

export interface AttachmentRowLike {
  readonly f: IrFunction;
  readonly mark: CircuitMark;
  readonly slots?: number;
}

export interface AttachmentOwnerLike extends InkOwner {
  readonly id: string;
  readonly pins: readonly AttachmentPinLike[];
  readonly rows: readonly AttachmentRowLike[];
  readonly pitch?: number;
  readonly verticalScaleX?: number;
}

export interface TerminalLabelPlacement {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly anchor: "start" | "end";
  readonly text: string;
}

export interface AttachmentRowText {
  readonly x: number;
  readonly y: number;
  readonly value: string;
  readonly size: number;
  readonly anchor: "start" | "middle" | "end";
}

export interface AttachmentCollectionInput {
  readonly node: AttachmentOwnerLike;
  readonly centers: readonly AttachmentPoint[];
  readonly vertical: boolean;
  readonly oneSided: (f: IrFunction, mark: CircuitMark) => boolean;
  readonly pinLabel: (pin: AttachmentPinLike) => string;
  readonly netIdByTerminal?: ReadonlyMap<string, string>;
  readonly weights?: ReadonlyMap<string, number>;
  readonly reserveWorstCaseStroke?: boolean;
  readonly omitDesignation?: boolean;
  readonly splitLandingPorts?: ReadonlySet<string>;
  readonly includeBothNorthBaselines?: boolean;
  readonly gangs?: readonly {
    readonly from: AttachmentPoint;
    readonly to: AttachmentPoint;
  }[];
  readonly rowTexts?: readonly AttachmentRowText[];
}

export function attachmentTerminalKey(terminal: TerminalId): string {
  return JSON.stringify([terminal.deviceUid, terminal.terminalKey]);
}

function sameTerminal(a: TerminalId, b: TerminalId): boolean {
  return a.deviceUid === b.deviceUid && a.terminalKey === b.terminalKey;
}

export function attachmentTarget(
  cx: number,
  cy: number,
  vertical: boolean,
  endIndex: 0 | 1,
): AttachmentPoint {
  return vertical
    ? { x: cx, y: cy + (endIndex === 0 ? -4 : 4) }
    : { x: cx + (endIndex === 0 ? -4 : 4), y: cy };
}

export function attachmentSideForEnd(
  vertical: boolean,
  endIndex: 0 | 1,
): AttachmentSide {
  return vertical
    ? endIndex === 0
      ? "NORTH"
      : "SOUTH"
    : endIndex === 0
      ? "WEST"
      : "EAST";
}

export function resolveAttachmentPin<
  P extends { readonly terminal: TerminalId; readonly side: string },
>(pins: readonly P[], terminal: TerminalId, side: AttachmentSide): P {
  return required(
    pins.find((p) => sameTerminal(p.terminal, terminal) && p.side === side) ??
      pins.find((p) => sameTerminal(p.terminal, terminal)),
    "Missing circuit attachment pin",
  );
}

/** Shared terminal label anchor used by both emission and obstacle reservation. */
export function terminalLabelPlacement(
  node: { readonly width: number; readonly height: number },
  pin: AttachmentPinLike,
  label: string,
  splitNorth = false,
): TerminalLabelPlacement {
  if (pin.side === "WEST")
    return {
      x: LATERAL_LABEL_INSET_MM,
      y: pin.y - LATERAL_LABEL_INSET_MM,
      size: TERMINAL_TEXT_SIZE,
      anchor: "start",
      text: label,
    };
  if (pin.side === "EAST")
    return {
      x: node.width - LATERAL_LABEL_INSET_MM,
      y: pin.y - LATERAL_LABEL_INSET_MM,
      size: TERMINAL_TEXT_SIZE,
      anchor: "end",
      text: label,
    };
  if (pin.side === "NORTH")
    return {
      x: pin.x + 1,
      y: splitNorth ? 3.8 : 6,
      size: TERMINAL_TEXT_SIZE,
      anchor: "start",
      text: label,
    };
  return {
    x: pin.x + 1,
    y: node.height - 1.5,
    size: TERMINAL_TEXT_SIZE,
    anchor: "start",
    text: label,
  };
}

/** Conservative glyph/run envelope across bundled and supported fallback metrics. */
export function terminalLabelRunBox(
  placement: TerminalLabelPlacement,
): AttachmentBox {
  const bundled = captionInk(
    placement.text,
    placement.x,
    placement.y,
    placement.size,
    placement.anchor,
  );
  const ink = printableTextInkMetrics(placement.text, placement.size);
  const left =
    placement.x - (placement.anchor === "end" ? ink.advance : 0) + ink.left;
  const right =
    placement.x - (placement.anchor === "end" ? ink.advance : 0) + ink.right;
  return {
    left: Math.min(bundled.left, left),
    right: Math.max(bundled.right, right),
    top: Math.min(bundled.top, placement.y - ink.top),
    bottom: Math.max(bundled.bottom, placement.y - ink.bottom),
  };
}

/** Reserve terminal labels; pre-layout NORTH pins with outside counts reserve both baselines. */
export function terminalLabelReservations(
  node: {
    readonly width: number;
    readonly height: number;
    readonly pins: readonly AttachmentPinLike[];
  },
  pinLabel: (pin: AttachmentPinLike) => string,
  options?: {
    readonly omitDesignation?: boolean;
    readonly splitLandingPorts?: ReadonlySet<string>;
    readonly includeBothNorthBaselines?: boolean;
  },
): AttachmentObstacle[] {
  const obstacles: AttachmentObstacle[] = [];
  for (const pin of node.pins) {
    if (pin.omitLabel) continue;
    const label = pinLabel(pin);
    const knownSplit =
      pin.side === "NORTH" &&
      Boolean(options?.omitDesignation) &&
      (pin.outside ?? 0) > 0 &&
      Boolean(options?.splitLandingPorts?.has(pin.id));
    const reserveBoth =
      pin.side === "NORTH" &&
      (pin.outside ?? 0) > 0 &&
      Boolean(options?.includeBothNorthBaselines);
    const modes = reserveBoth ? [false, true] : [knownSplit];
    for (const [mi, split] of modes.entries()) {
      const placement = terminalLabelPlacement(node, pin, label, split);
      obstacles.push({
        id: `label:${pin.id}:${mi}`,
        kind: "terminal-label",
        box: terminalLabelRunBox(placement),
        halfStrokeMm: 0,
        clearanceMm: ATTACHMENT_EFFECTIVE_LABEL_CLEARANCE_MM,
      });
    }
  }
  return obstacles;
}

export function isRoutableContactRow(row: AttachmentRowLike): boolean {
  return row.f.kind === "contact" && row.f.terminals.length === 2;
}

export function planCoversRow(
  plan: NodeAttachmentPlan,
  rowIndex: number,
): boolean {
  return plan.routes.some((r) => r.demand.rowIndex === rowIndex);
}

/** Collect every painted attachment end in exact authored row/end paint order. */
export function collectAttachmentDemands(
  input: AttachmentCollectionInput,
): AttachmentDemand[] {
  const { node, centers, vertical, oneSided, netIdByTerminal, weights } = input;
  const hasContactRow = node.rows.some(isRoutableContactRow);
  const demands: AttachmentDemand[] = [];
  let paintOrder = 0;
  for (const [rowIndex, row] of node.rows.entries()) {
    if (oneSided(row.f, row.mark) && row.f.kind !== "bus") continue;
    const center = required(centers[rowIndex], "Missing attachment row center");
    const ends: readonly (readonly [TerminalId, 0 | 1])[] =
      row.mark === "earth"
        ? [
            [
              required(row.f.terminals[0], "Missing first attachment terminal"),
              0,
            ],
          ]
        : [
            [
              required(row.f.terminals[0], "Missing first attachment terminal"),
              0,
            ],
            [
              required(
                row.f.terminals.at(-1),
                "Missing last attachment terminal",
              ),
              1,
            ],
          ];
    const routable = hasContactRow;
    for (const [terminal, endIndex] of ends) {
      const targetSide = attachmentSideForEnd(vertical, endIndex);
      const pin = resolveAttachmentPin(node.pins, terminal, targetSide);
      const pinIndex = node.pins.indexOf(pin);
      const terminalKey = attachmentTerminalKey(terminal);
      const netId =
        netIdByTerminal?.get(terminalKey) ?? `unknown-terminal:${terminalKey}`;
      const actualStrokeMm = terminalAttachmentStroke(pin.id, weights);
      const reservedStrokeMm = input.reserveWorstCaseStroke
        ? Math.max(ATTACHMENT_MAX_STROKE_MM, actualStrokeMm)
        : actualStrokeMm;
      demands.push({
        id: `${node.id}:r${rowIndex}:e${endIndex}`,
        appearanceId: node.id,
        originKey: `${node.id}:${pin.id}:${terminalKey}`,
        functionKey: row.f.id.functionKey,
        rowIndex,
        endIndex,
        pinId: pin.id,
        pinIndex,
        terminal,
        terminalKey,
        netId,
        origin: { x: pin.x, y: pin.y },
        originSide: pin.side,
        target: attachmentTarget(center.x, center.y, vertical, endIndex),
        targetSide,
        actualStrokeMm,
        reservedStrokeMm,
        routable,
        paintOrder: paintOrder++,
      });
    }
  }
  return demands;
}

function pointsToSegments(
  points: readonly (readonly [number, number])[],
): AttachmentSegment[] {
  const segments: AttachmentSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (!a || !b) continue;
    if (a[0] === b[0] && a[1] === b[1]) continue;
    segments.push([
      { x: a[0], y: a[1] },
      { x: b[0], y: b[1] },
    ]);
  }
  return segments;
}

function rowMarkObstacles(
  node: AttachmentOwnerLike,
  row: AttachmentRowLike,
  rowIndex: number,
  center: AttachmentPoint,
  vertical: boolean,
  rowDemands: readonly AttachmentDemand[],
): AttachmentObstacle[] {
  const obstacles: AttachmentObstacle[] = [];
  const allowedDemandIds = rowDemands.map((d) => d.id);
  const span =
    row.mark === "ac-input" || row.mark === "dc-output"
      ? conversionQualifierSpan(
          row.mark,
          vertical ? center.x : center.y,
          row.f.terminals.map((t) => {
            const p = required(
              node.pins.find((pin) => sameTerminal(pin.terminal, t)),
              "Missing conversion mark pin",
            );
            return vertical ? p.x : p.y;
          }),
        )
      : undefined;
  const markSegs = circuitMarkSegments(
    row.mark,
    center.x,
    center.y,
    vertical,
    span,
  );
  for (const [si, seg] of markSegs.entries())
    obstacles.push({
      id: `mark:r${rowIndex}:s${si}`,
      kind: "mark",
      segment: seg,
      halfStrokeMm: MARK_HALF_STROKE_MM,
      clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
      ...(allowedDemandIds.length ? { allowedDemandIds } : {}),
    });
  for (const [li, box] of circuitMarkLegendInk(
    row.mark,
    center.x,
    center.y,
  ).entries())
    obstacles.push({
      id: `mark-legend:r${rowIndex}:l${li}`,
      kind: "mark-legend",
      box,
      halfStrokeMm: 0,
      clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    });
  return obstacles;
}

function sourceStubOriginAllowance(
  node: AttachmentOwnerLike,
  pin: AttachmentPinLike,
  tip: AttachmentPoint,
  center: AttachmentPoint,
  vertical: boolean,
  netIdByTerminal?: ReadonlyMap<string, string>,
): { allowedOriginKey: string; allowedNetId: string } | undefined {
  // Only allow same-origin contact leads to coincide with a source stub when the stub
  // stops safely outside the ±4 mm mark landing zone and shares the same physical terminal & net.
  const distFromCenter = Math.abs(
    vertical ? tip.y - center.y : tip.x - center.x,
  );
  if (distFromCenter < 4 + ATTACHMENT_EFFECTIVE_GAP_MM) return undefined;
  const terminalKey = attachmentTerminalKey(pin.terminal);
  return {
    allowedOriginKey: `${node.id}:${pin.id}:${terminalKey}`,
    allowedNetId:
      netIdByTerminal?.get(terminalKey) ?? `unknown-terminal:${terminalKey}`,
  };
}

function interfaceRectObstacles(
  rowIndex: number,
  rect: { x: number; y: number; width: number; height: number },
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
    if (!a || !b) continue;
    out.push({
      id: `interface-rect:r${rowIndex}:e${i}`,
      kind: "interface",
      segment: [a, b],
      halfStrokeMm: UNSELECTED_ATTACHMENT_STROKE_MM / 2,
      clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    });
  }
  return out;
}

function interfaceObstacles(
  node: AttachmentOwnerLike,
  centers: readonly AttachmentPoint[],
  vertical: boolean,
  netIdByTerminal?: ReadonlyMap<string, string>,
): AttachmentObstacle[] {
  const obstacles: AttachmentObstacle[] = [];
  for (const [rowIndex, row] of node.rows.entries()) {
    if (!usesCircuitInterface(row.f.kind, row.mark)) continue;
    const center = required(centers[rowIndex], "Missing interface center");
    const pins = row.f.terminals.map((t) =>
      required(
        node.pins.find((p) => sameTerminal(p.terminal, t)),
        "Missing interface obstacle pin",
      ),
    );
    const source = row.f.kind === "source";
    for (const [pi, pin] of pins.entries()) {
      const tip = interfaceLeadTip(
        row.mark,
        pin,
        pins,
        center.x,
        center.y,
        vertical,
        source,
      );
      const allowance = source
        ? sourceStubOriginAllowance(
            node,
            pin,
            tip,
            center,
            vertical,
            netIdByTerminal,
          )
        : undefined;
      obstacles.push({
        id: `interface:r${rowIndex}:p${pi}`,
        kind: "interface",
        segment: [{ x: pin.x, y: pin.y }, tip],
        halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
        clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
        ...(allowance ?? {}),
      });
    }
    const rect = interfaceOutlineRect(
      row.mark,
      center.x,
      center.y,
      pins,
      vertical,
      source,
    );
    if (rect) obstacles.push(...interfaceRectObstacles(rowIndex, rect));
  }
  return obstacles;
}

function nonContactLeadObstacles(
  node: AttachmentOwnerLike,
  demands: readonly AttachmentDemand[],
): AttachmentObstacle[] {
  const obstacles: AttachmentObstacle[] = [];
  for (const demand of demands) {
    if (demand.routable) continue;
    const pts = circuitAttachmentPoints(
      { x: demand.origin.x, y: demand.origin.y, side: demand.originSide },
      demand.target,
      demand.targetSide,
      node.width,
      node.height,
    );
    for (const [si, seg] of pointsToSegments(pts).entries())
      obstacles.push({
        id: `legacy-lead:${demand.id}:s${si}`,
        kind: "non-contact-lead",
        segment: seg,
        halfStrokeMm: Math.max(
          demand.reservedStrokeMm / 2,
          ATTACHMENT_LEGACY_HALO_MM / 2,
        ),
        clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
      });
  }
  return obstacles;
}

/** Reserve actual painted terminal leads emitted by motor rows (non-painting one-sided rows never block). */
function motorLeadObstacles(
  input: AttachmentCollectionInput,
): AttachmentObstacle[] {
  const { node, centers, vertical, oneSided } = input;
  const obstacles: AttachmentObstacle[] = [];
  const pitch = node.pitch ?? 10;
  const scaleX = node.verticalScaleX ?? 1;
  for (const [rowIndex, row] of node.rows.entries()) {
    if (row.mark !== "motor" || !oneSided(row.f, row.mark)) continue;
    const center = required(centers[rowIndex], "Missing motor obstacle center");
    const span =
      (row.slots ?? Math.max(1, row.f.terminals.length)) *
      pitch *
      (vertical ? scaleX : 1);
    const pinCoords: number[] = [];
    for (const terminal of row.f.terminals) {
      const pin = node.pins.find((p) => sameTerminal(p.terminal, terminal));
      if (pin) pinCoords.push(vertical ? pin.x : pin.y);
    }
    const segs = circuitMotorLeadSegments(
      node.width,
      center.x,
      center.y,
      span,
      pinCoords,
      vertical,
    );
    for (const [si, seg] of segs.entries())
      obstacles.push({
        id: `motor-lead:r${rowIndex}:t${si}`,
        kind: "non-contact-lead",
        segment: seg,
        halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
        clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
      });
  }
  return obstacles;
}

function ownerMiscObstacles(
  input: AttachmentCollectionInput,
): AttachmentObstacle[] {
  const { node, centers, vertical } = input;
  const obstacles: AttachmentObstacle[] = [];
  for (const [ei, seg] of ownerExtraSegments(node, centers, vertical).entries())
    obstacles.push({
      id: `owner-extra:${ei}`,
      kind: "enclosure",
      segment: seg,
      halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
      clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    });
  for (const pin of node.pins)
    obstacles.push({
      id: `pin-marker:${pin.id}`,
      kind: "pin-marker",
      box: {
        left: pin.x - ATTACHMENT_PIN_MARKER_RADIUS_MM,
        right: pin.x + ATTACHMENT_PIN_MARKER_RADIUS_MM,
        top: pin.y - ATTACHMENT_PIN_MARKER_RADIUS_MM,
        bottom: pin.y + ATTACHMENT_PIN_MARKER_RADIUS_MM,
      },
      halfStrokeMm: 0,
      clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
      allowedOriginKey: `${node.id}:${pin.id}:${attachmentTerminalKey(pin.terminal)}`,
    });
  for (const [gi, gang] of (input.gangs ?? []).entries())
    obstacles.push({
      id: `gang:${gi}`,
      kind: "gang",
      segment: [gang.from, gang.to],
      halfStrokeMm: 0.125,
      clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    });
  for (const [ti, rowText] of (input.rowTexts ?? []).entries())
    obstacles.push({
      id: `row-text:${ti}`,
      kind: "row-text",
      box: captionInk(
        rowText.value,
        rowText.x,
        rowText.y,
        rowText.size,
        rowText.anchor,
      ),
      halfStrokeMm: 0,
      clearanceMm: ATTACHMENT_EFFECTIVE_LABEL_CLEARANCE_MM,
    });
  if (node.boundary)
    obstacles.push({
      id: "boundary-text",
      kind: "boundary-text",
      box: captionInk(
        "BOUNDARY",
        node.width / 2,
        node.height - (vertical ? 7 : 1),
        2.5,
        "middle",
      ),
      halfStrokeMm: 0,
      clearanceMm: ATTACHMENT_EFFECTIVE_LABEL_CLEARANCE_MM,
    });
  return obstacles;
}

/** Collect all fixed owner ink obstacles before allocating contact attachment tracks. */
export function collectAttachmentObstacles(
  input: AttachmentCollectionInput,
  demands?: readonly AttachmentDemand[],
): AttachmentObstacle[] {
  const { node, centers, vertical, pinLabel } = input;
  const resolvedDemands = demands ?? collectAttachmentDemands(input);
  const obstacles: AttachmentObstacle[] = [
    ...terminalLabelReservations(node, pinLabel, {
      ...(input.omitDesignation !== undefined
        ? { omitDesignation: input.omitDesignation }
        : {}),
      ...(input.splitLandingPorts
        ? { splitLandingPorts: input.splitLandingPorts }
        : {}),
      ...(input.includeBothNorthBaselines !== undefined
        ? { includeBothNorthBaselines: input.includeBothNorthBaselines }
        : {}),
    }),
    ...interfaceObstacles(node, centers, vertical, input.netIdByTerminal),
    ...nonContactLeadObstacles(node, resolvedDemands),
    ...motorLeadObstacles(input),
    ...ownerMiscObstacles(input),
  ];
  for (const [rowIndex, row] of node.rows.entries()) {
    const center = required(centers[rowIndex], "Missing obstacle row center");
    const rowDemands = resolvedDemands.filter((d) => d.rowIndex === rowIndex);
    obstacles.push(
      ...rowMarkObstacles(node, row, rowIndex, center, vertical, rowDemands),
    );
  }
  return obstacles;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Immutable fingerprint binding an attachment plan to its exact inner-body geometry. */
export function attachmentPlanFingerprint(
  input: Pick<
    AttachmentCollectionInput,
    "node" | "centers" | "vertical" | "pinLabel" | "reserveWorstCaseStroke"
  >,
): string {
  const { node, centers, vertical, pinLabel } = input;
  return JSON.stringify({
    id: node.id,
    w: r3(node.width),
    h: r3(node.height),
    v: vertical,
    wc: Boolean(input.reserveWorstCaseStroke),
    pins: node.pins.map((p) => [
      p.id,
      p.terminal.deviceUid,
      p.terminal.terminalKey,
      p.side,
      r3(p.x),
      r3(p.y),
      p.omitLabel ? "" : pinLabel(p),
    ]),
    rows: node.rows.map((row, i) => {
      const c = centers[i];
      return [row.f.id.functionKey, row.mark, c ? r3(c.x) : 0, c ? r3(c.y) : 0];
    }),
  });
}
