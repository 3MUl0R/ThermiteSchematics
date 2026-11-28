import { describe, expect, it } from "vitest";
import {
  attachmentPlanFingerprint,
  attachmentTerminalKey,
  collectAttachmentDemands,
  collectAttachmentObstacles,
  terminalLabelPlacement,
  terminalLabelReservations,
  type AttachmentOwnerLike,
} from "../src/symbols/circuit-attachment-plan.js";
import { renderSchematicPacket } from "../src/sheets.js";
import { parallelCircuitFixture } from "./circuit-fixture.js";

const SAMPLE_UID = "20000000-0000-4000-8000-000000000001";
const term = (terminalKey: string) => ({ deviceUid: SAMPLE_UID, terminalKey });

function sampleRows(): AttachmentOwnerLike["rows"] {
  return [
    {
      f: {
        id: { deviceUid: SAMPLE_UID, functionKey: "c1" },
        kind: "contact",
        terminals: [term("11"), term("12")],
      },
      mark: "contact-nc",
    },
    {
      f: {
        id: { deviceUid: SAMPLE_UID, functionKey: "c2" },
        kind: "contact",
        terminals: [term("11"), term("14")],
      },
      mark: "contact-no",
    },
    {
      f: {
        id: { deviceUid: SAMPLE_UID, functionKey: "coil" },
        kind: "coil",
        terminals: [term("A1"), term("A2")],
      },
      mark: "coil",
    },
  ];
}

function makePin(
  id: string,
  key: string,
  x: number,
  y: number,
  side: "WEST" | "EAST" | "NORTH" | "SOUTH",
  outside = 0,
): AttachmentOwnerLike["pins"][number] {
  return { id, terminal: term(key), x, y, side, label: key, outside };
}

function samplePins(vertical: boolean): AttachmentOwnerLike["pins"] {
  if (vertical)
    return [
      makePin("n0p0", "11", 10.5, 0, "NORTH", 1),
      makePin("n0p1", "12", 10.5, 36, "SOUTH"),
      makePin("n0p2", "14", 17.5, 36, "SOUTH"),
      makePin("n0p3", "A1", 24.5, 0, "NORTH"),
      makePin("n0p4", "A2", 24.5, 36, "SOUTH"),
    ];
  return [
    makePin("n0p0", "11", 0, 8.5, "WEST", 1),
    makePin("n0p1", "12", 36, 8.5, "EAST"),
    makePin("n0p2", "14", 36, 15.5, "EAST"),
    makePin("n0p3", "A1", 0, 22.5, "WEST"),
    makePin("n0p4", "A2", 36, 22.5, "EAST"),
  ];
}

function sampleOwner(vertical: boolean): {
  node: AttachmentOwnerLike;
  centers: { x: number; y: number }[];
} {
  const node: AttachmentOwnerLike = {
    id: "n0",
    width: vertical ? 35 : 36,
    height: vertical ? 36 : 30,
    boundary: false,
    type: { symbol: "thermite:relay" },
    sourceTerminalKeys: [],
    rows: sampleRows(),
    pins: samplePins(vertical),
  };
  const centers = vertical
    ? [
        { x: 10.5, y: 18 },
        { x: 17.5, y: 18 },
        { x: 24.5, y: 18 },
      ]
    : [
        { x: 18, y: 8.5 },
        { x: 18, y: 15.5 },
        { x: 18, y: 22.5 },
      ];
  return { node, centers };
}

describe("circuit-attachment-plan geometry extraction", () => {
  const pinLabel = (p: {
    readonly label?: string;
    readonly outside?: number;
  }) => `${p.label ?? ""}${p.outside ? ` [+${p.outside}]` : ""}`;

  it("collects demands with distinct unknown-terminal nets and routable flags", () => {
    const { node, centers } = sampleOwner(true);
    const t11 = node.pins[0]?.terminal;
    if (!t11) throw new Error("Missing sample terminal 11");
    const netMap = new Map([[attachmentTerminalKey(t11), "net-11"]]);
    const demands = collectAttachmentDemands({
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
      netIdByTerminal: netMap,
      reserveWorstCaseStroke: true,
    });
    expect(demands).toHaveLength(6);
    expect(demands.filter((d) => d.routable)).toHaveLength(6);
    expect(demands.filter((d) => !d.routable)).toHaveLength(0);
    expect(demands[0]?.netId).toBe("net-11");
    expect(demands[2]?.netId).toBe("net-11");
    expect(demands[0]?.originKey).toBe(demands[2]?.originKey);
    expect(demands[1]?.netId).not.toBe(demands[3]?.netId);
    expect(demands[0]?.reservedStrokeMm).toBe(0.55);

    // Non-contact-only owner keeps legacy non-routable demands and reserves them as obstacles.
    const coilOnlyNode = { ...node, rows: node.rows.slice(2) };
    const coilDemands = collectAttachmentDemands({
      node: coilOnlyNode,
      centers: centers.slice(2),
      vertical: true,
      oneSided: () => false,
      pinLabel,
    });
    expect(coilDemands).toHaveLength(2);
    expect(coilDemands.every((d) => !d.routable)).toBe(true);
    const coilObstacles = collectAttachmentObstacles(
      {
        node: coilOnlyNode,
        centers: centers.slice(2),
        vertical: true,
        oneSided: () => false,
        pinLabel,
      },
      coilDemands,
    );
    expect(coilObstacles.some((o) => o.kind === "non-contact-lead")).toBe(true);
    expect(
      coilObstacles
        .filter((o) => o.kind === "non-contact-lead")
        .every((o) => o.allowedOriginKey === undefined),
    ).toBe(true);
  });

  it("reserves both NORTH baselines when pre-layout outside count is present", () => {
    const { node, centers } = sampleOwner(true);
    const both = terminalLabelReservations(node, pinLabel, {
      includeBothNorthBaselines: true,
    });
    const p0Labels = both.filter((o) => o.id.startsWith("label:n0p0:"));
    expect(p0Labels).toHaveLength(2);
    expect(p0Labels[0]?.box?.bottom).not.toBe(p0Labels[1]?.box?.bottom);
    const p3Labels = both.filter((o) => o.id.startsWith("label:n0p3:"));
    expect(p3Labels).toHaveLength(1);
    const obstacles = collectAttachmentObstacles({
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
      includeBothNorthBaselines: true,
    });
    expect(obstacles.some((o) => o.kind === "mark")).toBe(true);
    expect(obstacles.some((o) => o.kind === "pin-marker")).toBe(true);
    expect(obstacles.some((o) => o.kind === "terminal-label")).toBe(true);
  });

  it("matches terminal label placement across all four faces", () => {
    const { node: ttb } = sampleOwner(true);
    const { node: ltr } = sampleOwner(false);
    const nPin = ttb.pins[0];
    const sPin = ttb.pins[1];
    const wPin = ltr.pins[0];
    const ePin = ltr.pins[1];
    if (!nPin || !sPin || !wPin || !ePin)
      throw new Error("Missing sample pins");
    expect(terminalLabelPlacement(ttb, nPin, "11 [+1]", false)).toEqual({
      x: 11.5,
      y: 6,
      size: 2.5,
      anchor: "start",
      text: "11 [+1]",
    });
    expect(terminalLabelPlacement(ttb, nPin, "11 [+1]", true).y).toBe(3.8);
    expect(terminalLabelPlacement(ttb, sPin, "12", false).y).toBe(34.5);
    expect(terminalLabelPlacement(ltr, wPin, "11 [+1]", false)).toEqual({
      x: 1.5,
      y: 7,
      size: 2.5,
      anchor: "start",
      text: "11 [+1]",
    });
    expect(terminalLabelPlacement(ltr, ePin, "12", false)).toEqual({
      x: 34.5,
      y: 7,
      size: 2.5,
      anchor: "end",
      text: "12",
    });
  });

  it("produces deterministic geometry fingerprints sensitive to dimensions", () => {
    const { node, centers } = sampleOwner(true);
    const a = attachmentPlanFingerprint({
      node,
      centers,
      vertical: true,
      pinLabel,
    });
    const b = attachmentPlanFingerprint({
      node,
      centers,
      vertical: true,
      pinLabel,
    });
    const c = attachmentPlanFingerprint({
      node: { ...node, width: node.width + 1 },
      centers,
      vertical: true,
      pinLabel,
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("preserves byte-identical baseline rendering before allocator activation", async () => {
    const { ir, view, dispose } = await parallelCircuitFixture(true);
    try {
      const request = {
        format: "schematic-packet-request/0.1" as const,
        page: {
          size: "tabloid" as const,
          orientation: "landscape" as const,
          marginMm: 10,
        },
        index: false,
        views: [view],
      };
      const a = await renderSchematicPacket(ir, request);
      const b = await renderSchematicPacket(ir, request);
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) {
        expect(a.value.sheets.map((s) => s.svg)).toEqual(
          b.value.sheets.map((s) => s.svg),
        );
      }
    } finally {
      await dispose();
    }
  });
});
