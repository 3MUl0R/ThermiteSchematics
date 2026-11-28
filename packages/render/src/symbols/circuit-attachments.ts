import type { TerminalId } from "@thermite/compiler";
import { required } from "../presentation/util.js";
import { escapeXmlAttribute as attr } from "../svg/escape.js";
import { terminalAttachmentStroke } from "./attachment-stroke.js";
import {
  attachmentSideForEnd,
  attachmentTarget,
  resolveAttachmentPin,
} from "./circuit-attachment-plan.js";
import { circuitAttachment } from "./circuit.js";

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
