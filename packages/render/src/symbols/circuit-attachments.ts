import type { TerminalId } from "@thermite/compiler";
import { required } from "../presentation/util.js";
import { escapeXmlAttribute as attr } from "../svg/escape.js";
import { terminalAttachmentStroke } from "./attachment-stroke.js";
import {
  attachmentSideForEnd,
  attachmentTarget,
  resolveAttachmentPin,
} from "./circuit-attachment-plan.js";
import {
  ATTACHMENT_EFFECTIVE_GAP_MM,
  type AttachmentCrossing,
  type AttachmentPoint,
  type NodeAttachmentPlan,
  type PlannedDemandRoute,
} from "./circuit-attachment-types.js";
import { circuitAttachment } from "./circuit.js";

const n = (v: number) => String(Number(v.toFixed(3)));

function pointsPathD(points: readonly AttachmentPoint[]): string {
  return points.map((p, i) => `${i ? "L" : "M"} ${n(p.x)} ${n(p.y)}`).join(" ");
}

function emitCrossingKnockout(
  crossing: AttachmentCrossing,
  overStrokeMm: number,
): string {
  const [a, b] = crossing.knockoutSegment;
  const widthMm =
    Math.round((overStrokeMm + 2 * ATTACHMENT_EFFECTIVE_GAP_MM) * 1000) / 1000;
  return `<path d="M ${n(a.x)} ${n(a.y)} L ${n(b.x)} ${n(b.y)}" fill="none" stroke="white" stroke-width="${n(widthMm)}" stroke-linecap="butt"/>`;
}

/** Emit one verified planned contact-attachment end with local-only crossing halos. */
export function emitPlannedAttachment(
  route: PlannedDemandRoute,
  plan: NodeAttachmentPlan,
  weights?: ReadonlyMap<string, number>,
): string {
  const { demand, points } = route;
  const stroke = terminalAttachmentStroke(demand.pinId, weights);
  const knockouts = plan.crossings
    .filter(
      (c) =>
        c.overDemandId === demand.id && c.overPaintOrder === demand.paintOrder,
    )
    .map((c) => emitCrossingKnockout(c, stroke))
    .join("");
  const d = pointsPathD(points);
  const terminalAttr = JSON.stringify([
    demand.terminal.deviceUid,
    demand.terminal.terminalKey,
  ]);
  return `<g data-terminal-attachment="${attr(terminalAttr)}" data-attachment-from="${attr(JSON.stringify(demand.origin))}" data-attachment-to="${attr(JSON.stringify(demand.target))}">${knockouts}<path data-electrical-role="terminal-lead" d="${d}" fill="none" stroke="#17212b" stroke-width="${n(stroke)}" stroke-linecap="butt" stroke-linejoin="miter"/></g>`;
}

/** Emit all planned attachments for a single contact row in exact authored end order. */
export function emitPlannedRowAttachments(
  rowIndex: number,
  plan: NodeAttachmentPlan,
  weights?: ReadonlyMap<string, number>,
): string {
  return plan.routes
    .filter((r) => r.demand.rowIndex === rowIndex)
    .sort((a, b) => a.demand.endIndex - b.demand.endIndex)
    .map((r) => emitPlannedAttachment(r, plan, weights))
    .join("");
}

type AttachmentNode = {
  width: number;
  height: number;
  pins: {
    id: string;
    terminal: TerminalId;
    x: number;
    y: number;
    side: string;
  }[];
};

/** Preserve catalog attachment geometry while selecting ink by the routed port. */
export function circuitTerminalAttachments(
  node: AttachmentNode,
  terminals: readonly TerminalId[],
  earth: boolean,
  vertical: boolean,
  cx: number,
  cy: number,
  weights?: ReadonlyMap<string, number>,
): string {
  const ends: readonly (readonly [TerminalId, 0 | 1])[] = earth
    ? [[required(terminals[0], "Missing first attachment terminal"), 0]]
    : [
        [required(terminals[0], "Missing first attachment terminal"), 0],
        [required(terminals.at(-1), "Missing last attachment terminal"), 1],
      ];
  return ends
    .map(([terminal, i]) => {
      const side = attachmentSideForEnd(vertical, i);
      const pin = resolveAttachmentPin(node.pins, terminal, side);
      const target = attachmentTarget(cx, cy, vertical, i);
      return `<g data-terminal-attachment="${attr(JSON.stringify([terminal.deviceUid, terminal.terminalKey]))}" data-attachment-from="${attr(JSON.stringify({ x: pin.x, y: pin.y }))}" data-attachment-to="${attr(JSON.stringify(target))}">${circuitAttachment(pin, target, side, node.width, node.height, terminalAttachmentStroke(pin.id, weights))}</g>`;
    })
    .join("");
}
