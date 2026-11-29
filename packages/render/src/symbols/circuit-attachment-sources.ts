import type { TerminalId } from "@thermite/compiler";
import { required } from "../presentation/util.js";
import { UNSELECTED_ATTACHMENT_STROKE_MM } from "./attachment-stroke.js";
import {
  obstacleClearsMarks,
  rectEdgeObstacles,
} from "./circuit-attachment-spatial.js";
import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  type AttachmentObstacle,
  type AttachmentPoint,
} from "./circuit-attachment-types.js";
import {
  interfaceLeadTip,
  interfaceOutlineRect,
  usesCircuitInterface,
} from "./circuit-interface.js";
import { windingSegments } from "./circuit-owner-ink.js";
import { PRINTABLE_SYMBOL_POLICY } from "./printable-policy.js";
import type {
  AttachmentOwnerLike,
  AttachmentPinLike,
  AttachmentRowLike,
} from "./circuit-attachment-plan.js";

function sameTerminal(a: TerminalId, b: TerminalId): boolean {
  return a.deviceUid === b.deviceUid && a.terminalKey === b.terminalKey;
}

function terminalKeyOf(terminal: TerminalId): string {
  return JSON.stringify([terminal.deviceUid, terminal.terminalKey]);
}

function sourceRowPaintedObstacles(params: {
  readonly node: AttachmentOwnerLike;
  readonly row: AttachmentRowLike;
  readonly rowIndex: number;
  readonly center: AttachmentPoint;
  readonly pins: readonly AttachmentPinLike[];
  readonly vertical: boolean;
  readonly rowMarks: readonly AttachmentObstacle[];
}): AttachmentObstacle[] {
  const { node, row, rowIndex, center, pins, vertical } = params;
  const out = [...params.rowMarks];
  const rect = interfaceOutlineRect(
    row.mark,
    center.x,
    center.y,
    pins,
    vertical,
    row.f.kind === "source",
  );
  if (rect)
    out.push(
      ...rectEdgeObstacles(
        `interface-rect:r${rowIndex}`,
        "interface",
        rect,
        UNSELECTED_ATTACHMENT_STROKE_MM / 2,
        "source",
      ),
    );
  if (row.mark === "winding")
    for (const [wi, seg] of windingSegments(
      node,
      row.f,
      center,
      vertical,
    ).entries())
      out.push({
        id: `source-winding:r${rowIndex}:s${wi}`,
        kind: "winding",
        segment: seg,
        halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
        clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
        markOwner: "source",
      });
  return out;
}

function sourceStubOriginAllowance(params: {
  readonly node: AttachmentOwnerLike;
  readonly pin: AttachmentPinLike;
  readonly tip: AttachmentPoint;
  readonly center: AttachmentPoint;
  readonly vertical: boolean;
  readonly sourceClears: boolean;
  readonly contactMarks: readonly AttachmentObstacle[];
  readonly netIdByTerminal?: ReadonlyMap<string, string>;
}): { allowedOriginKey: string; allowedNetId: string } | undefined {
  if (!params.sourceClears) return undefined;
  const distFromCenter = Math.abs(
    params.vertical
      ? params.tip.y - params.center.y
      : params.tip.x - params.center.x,
  );
  if (distFromCenter < 4 + ATTACHMENT_EFFECTIVE_GAP_MM) return undefined;
  const stubObs: AttachmentObstacle = {
    id: "stub-check",
    kind: "interface",
    segment: [{ x: params.pin.x, y: params.pin.y }, params.tip],
    halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
    clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
  };
  if (!obstacleClearsMarks(stubObs, params.contactMarks)) return undefined;
  const terminalKey = terminalKeyOf(params.pin.terminal);
  return {
    allowedOriginKey: `${params.node.id}:${params.pin.id}:${terminalKey}`,
    allowedNetId:
      params.netIdByTerminal?.get(terminalKey) ??
      `unknown-terminal:${terminalKey}`,
  };
}

function interfacePinObstacle(params: {
  readonly node: AttachmentOwnerLike;
  readonly row: AttachmentRowLike;
  readonly rowIndex: number;
  readonly pin: AttachmentPinLike;
  readonly pinIndex: number;
  readonly pins: readonly AttachmentPinLike[];
  readonly center: AttachmentPoint;
  readonly vertical: boolean;
  readonly source: boolean;
  readonly sourceClears: boolean;
  readonly contactMarks: readonly AttachmentObstacle[];
  readonly netIdByTerminal?: ReadonlyMap<string, string>;
}): AttachmentObstacle {
  const { node, row, rowIndex, pin, pinIndex, pins, center, vertical, source } =
    params;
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
    ? sourceStubOriginAllowance({
        node,
        pin,
        tip,
        center,
        vertical,
        sourceClears: params.sourceClears,
        contactMarks: params.contactMarks,
        ...(params.netIdByTerminal
          ? { netIdByTerminal: params.netIdByTerminal }
          : {}),
      })
    : undefined;
  return {
    id: `interface:r${rowIndex}:p${pinIndex}`,
    kind: "interface",
    segment: [{ x: pin.x, y: pin.y }, tip],
    halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
    clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
    ...(source ? { markOwner: "source" as const } : {}),
    ...(allowance ?? {}),
  };
}

function interfaceRowObstacles(params: {
  readonly node: AttachmentOwnerLike;
  readonly row: AttachmentRowLike;
  readonly rowIndex: number;
  readonly center: AttachmentPoint;
  readonly vertical: boolean;
  readonly rowMarks: readonly AttachmentObstacle[];
  readonly contactMarks: readonly AttachmentObstacle[];
  readonly netIdByTerminal?: ReadonlyMap<string, string>;
}): AttachmentObstacle[] {
  const { node, row, rowIndex, center, vertical, contactMarks } = params;
  const pins = row.f.terminals.map((t) =>
    required(
      node.pins.find((p) => sameTerminal(p.terminal, t)),
      "Missing interface obstacle pin",
    ),
  );
  const source = row.f.kind === "source";
  const sourceClears =
    source &&
    sourceRowPaintedObstacles({
      node,
      row,
      rowIndex,
      center,
      pins,
      vertical,
      rowMarks: params.rowMarks,
    }).every((o) => obstacleClearsMarks(o, contactMarks));
  const obstacles = pins.map((pin, pinIndex) =>
    interfacePinObstacle({
      node,
      row,
      rowIndex,
      pin,
      pinIndex,
      pins,
      center,
      vertical,
      source,
      sourceClears,
      contactMarks,
      ...(params.netIdByTerminal
        ? { netIdByTerminal: params.netIdByTerminal }
        : {}),
    }),
  );
  const rect = interfaceOutlineRect(
    row.mark,
    center.x,
    center.y,
    pins,
    vertical,
    source,
  );
  if (rect)
    obstacles.push(
      ...rectEdgeObstacles(
        `interface-rect:r${rowIndex}`,
        "interface",
        rect,
        UNSELECTED_ATTACHMENT_STROKE_MM / 2,
        source ? "source" : undefined,
      ),
    );
  return obstacles;
}

/** Collect interface/source stubs, outline rects, and winding obstacles with contact-mark clearance proof. */
export function interfaceAndSourceObstacles(params: {
  readonly node: AttachmentOwnerLike;
  readonly centers: readonly AttachmentPoint[];
  readonly vertical: boolean;
  readonly rowMarksByRow: ReadonlyMap<number, readonly AttachmentObstacle[]>;
  readonly contactMarks: readonly AttachmentObstacle[];
  readonly netIdByTerminal?: ReadonlyMap<string, string>;
}): AttachmentObstacle[] {
  const { node, centers, vertical, rowMarksByRow, contactMarks } = params;
  const obstacles: AttachmentObstacle[] = [];
  for (const [rowIndex, row] of node.rows.entries()) {
    const center = required(centers[rowIndex], "Missing interface center");
    if (usesCircuitInterface(row.f.kind, row.mark)) {
      obstacles.push(
        ...interfaceRowObstacles({
          node,
          row,
          rowIndex,
          center,
          vertical,
          rowMarks: rowMarksByRow.get(rowIndex) ?? [],
          contactMarks,
          ...(params.netIdByTerminal
            ? { netIdByTerminal: params.netIdByTerminal }
            : {}),
        }),
      );
      continue;
    }
    if (row.f.kind === "source" && row.mark === "winding") {
      for (const [wi, seg] of windingSegments(
        node,
        row.f,
        center,
        vertical,
      ).entries())
        obstacles.push({
          id: `source-winding:r${rowIndex}:s${wi}`,
          kind: "winding",
          segment: seg,
          halfStrokeMm: PRINTABLE_SYMBOL_POLICY.conductorStrokeMm / 2,
          clearanceMm: ATTACHMENT_EFFECTIVE_GAP_MM,
          markOwner: "source",
        });
    }
  }
  return obstacles;
}
