import { describe, expect, it } from "vitest";
import {
  planAttachmentCrossings,
  validateAttachmentPlan,
} from "../src/symbols/circuit-attachment-clearance.js";
import type {
  AttachmentDemand,
  AttachmentObstacle,
  PlannedDemandRoute,
} from "../src/symbols/circuit-attachment-types.js";

const UID = "20000000-0000-4000-8000-000000000001";

function makeDemand(
  overrides: Partial<AttachmentDemand> & {
    readonly id: string;
    readonly pinId: string;
    readonly terminalKeyName: string;
    readonly origin: { readonly x: number; readonly y: number };
    readonly target: { readonly x: number; readonly y: number };
    readonly paintOrder: number;
  },
): AttachmentDemand {
  const terminal = { deviceUid: UID, terminalKey: overrides.terminalKeyName };
  const terminalKey = JSON.stringify([UID, overrides.terminalKeyName]);
  return {
    id: overrides.id,
    appearanceId: "n0",
    originKey: `n0:${overrides.pinId}:${terminalKey}`,
    functionKey: overrides.functionKey ?? "c1",
    rowIndex: overrides.rowIndex ?? 0,
    endIndex: overrides.endIndex ?? 0,
    pinId: overrides.pinId,
    pinIndex: overrides.pinIndex ?? 0,
    terminal,
    terminalKey,
    netId: overrides.netId ?? `net-${overrides.terminalKeyName}`,
    origin: overrides.origin,
    originSide: overrides.originSide ?? "NORTH",
    target: overrides.target,
    targetSide: overrides.targetSide ?? "NORTH",
    actualStrokeMm: overrides.actualStrokeMm ?? 0.35,
    reservedStrokeMm: overrides.reservedStrokeMm ?? 0.35,
    routable: true,
    paintOrder: overrides.paintOrder,
  };
}

describe("circuit-attachment-clearance verifier", () => {
  const bounds = { left: 0, right: 120, top: 0, bottom: 40 };

  it("enforces exact 0.302 mm gap boundary on parallel distinct-origin leads", () => {
    const dA = makeDemand({
      id: "dA",
      pinId: "p0",
      terminalKeyName: "8",
      origin: { x: 10, y: 0 },
      target: { x: 10, y: 12 },
      paintOrder: 0,
      actualStrokeMm: 0.35,
      reservedStrokeMm: 0.35,
    });
    const dB = makeDemand({
      id: "dB",
      pinId: "p1",
      terminalKeyName: "46",
      origin: { x: 10.651, y: 0 },
      target: { x: 10.651, y: 12 },
      paintOrder: 1,
      actualStrokeMm: 0.35,
      reservedStrokeMm: 0.35,
    });
    // 0.35/2 + 0.35/2 + 0.302 = 0.652 -> 0.651 fails, 0.653 passes.
    const failRes = validateAttachmentPlan({
      demands: [dA, dB],
      routes: [
        { demand: dA, points: [dA.origin, dA.target], legacySafe: false },
        { demand: dB, points: [dB.origin, dB.target], legacySafe: false },
      ],
      obstacles: [],
      bounds,
      vertical: true,
    });
    expect(failRes.ok).toBe(false);

    const dBOk = {
      ...dB,
      origin: { x: 10.653, y: 0 },
      target: { x: 10.653, y: 12 },
    };
    const passRes = validateAttachmentPlan({
      demands: [dA, dBOk],
      routes: [
        { demand: dA, points: [dA.origin, dA.target], legacySafe: false },
        { demand: dBOk, points: [dBOk.origin, dBOk.target], legacySafe: false },
      ],
      obstacles: [],
      bounds,
      vertical: true,
    });
    expect(passRes.ok).toBe(true);
  });

  it("rejects the 0.2 mm parallel defect and same-net distinct-terminal overlap", () => {
    const dA = makeDemand({
      id: "dA",
      pinId: "p0",
      terminalKeyName: "111111",
      netId: "shared-net",
      origin: { x: 10, y: 0 },
      target: { x: 10, y: 12 },
      paintOrder: 0,
    });
    const dB = makeDemand({
      id: "dB",
      pinId: "p1",
      terminalKeyName: "333333",
      netId: "shared-net",
      origin: { x: 10.2, y: 0 },
      target: { x: 10.2, y: 12 },
      paintOrder: 1,
    });
    const res = validateAttachmentPlan({
      demands: [dA, dB],
      routes: [
        { demand: dA, points: [dA.origin, dA.target], legacySafe: false },
        { demand: dB, points: [dB.origin, dB.target], legacySafe: false },
      ],
      obstacles: [],
      bounds,
      vertical: true,
    });
    expect(res.ok).toBe(false);
  });

  it("approves isolated perpendicular crossings and picks the last paint order as over", () => {
    const dA0 = makeDemand({
      id: "dA0",
      pinId: "p0",
      terminalKeyName: "11",
      origin: { x: 10, y: 0 },
      target: { x: 10, y: 12 },
      paintOrder: 0,
    });
    const dB = makeDemand({
      id: "dB",
      pinId: "p1",
      terminalKeyName: "21",
      origin: { x: 20, y: 0 },
      target: { x: 4, y: 12 },
      paintOrder: 1,
    });
    const dA1 = makeDemand({
      id: "dA1",
      pinId: "p0",
      terminalKeyName: "11",
      origin: { x: 10, y: 0 },
      target: { x: 10, y: 12 },
      paintOrder: 2,
    });
    const routes: PlannedDemandRoute[] = [
      {
        demand: dA0,
        points: [
          { x: 10, y: 0 },
          { x: 10, y: 12 },
        ],
        legacySafe: false,
      },
      {
        demand: dB,
        points: [
          { x: 20, y: 0 },
          { x: 20, y: 6 },
          { x: 4, y: 6 },
          { x: 4, y: 12 },
        ],
        legacySafe: false,
      },
      {
        demand: dA1,
        points: [
          { x: 10, y: 0 },
          { x: 10, y: 12 },
        ],
        legacySafe: false,
      },
    ];
    const plan = planAttachmentCrossings(routes, []);
    expect(plan.ok).toBe(true);
    expect(plan.crossings).toHaveLength(1);
    expect(plan.crossings[0]?.overOriginKey).toBe(dA0.originKey);
    expect(plan.crossings[0]?.overPaintOrder).toBe(2);
    expect(plan.crossings[0]?.knockoutWidthMm).toBeCloseTo(0.954, 3);
  });

  it("rejects crossing knockouts that intrude on a terminal label or bend", () => {
    const dA = makeDemand({
      id: "dA",
      pinId: "p0",
      terminalKeyName: "11",
      origin: { x: 10, y: 0 },
      target: { x: 10, y: 12 },
      paintOrder: 0,
    });
    const dB = makeDemand({
      id: "dB",
      pinId: "p1",
      terminalKeyName: "21",
      origin: { x: 20, y: 0 },
      target: { x: 4, y: 12 },
      paintOrder: 1,
    });
    const label: AttachmentObstacle = {
      id: "label:p0:0",
      kind: "terminal-label",
      box: { left: 10.6, right: 16, top: 4.5, bottom: 6.5 },
      halfStrokeMm: 0,
      clearanceMm: 0.502,
    };
    const routes: PlannedDemandRoute[] = [
      {
        demand: dA,
        points: [
          { x: 10, y: 0 },
          { x: 10, y: 12 },
        ],
        legacySafe: false,
      },
      {
        demand: dB,
        points: [
          { x: 20, y: 0 },
          { x: 20, y: 6 },
          { x: 4, y: 6 },
          { x: 4, y: 12 },
        ],
        legacySafe: false,
      },
    ];
    const plan = planAttachmentCrossings(routes, [label]);
    expect(plan.ok).toBe(false);
  });

  it("rejects legacy mode whenever a physical common has multiple branches", () => {
    const d0 = makeDemand({
      id: "d0",
      pinId: "p0",
      terminalKeyName: "11",
      origin: { x: 10, y: 0 },
      target: { x: 10, y: 12 },
      paintOrder: 0,
    });
    const d1 = makeDemand({
      id: "d1",
      pinId: "p0",
      terminalKeyName: "11",
      origin: { x: 10, y: 0 },
      target: { x: 17, y: 12 },
      paintOrder: 1,
    });
    const res = validateAttachmentPlan({
      demands: [d0, d1],
      routes: [
        {
          demand: d0,
          points: [
            { x: 10, y: 0 },
            { x: 10, y: 12 },
          ],
          legacySafe: true,
        },
        {
          demand: d1,
          points: [
            { x: 10, y: 0 },
            { x: 10, y: 8 },
            { x: 17, y: 8 },
            { x: 17, y: 12 },
          ],
          legacySafe: true,
        },
      ],
      obstacles: [],
      bounds,
      vertical: true,
      legacyMode: true,
    });
    expect(res.ok).toBe(false);
  });

  it("rejects the miter-join counterexample (0.075 mm actual corner separation) and accepts safe miter corners", () => {
    const dA = makeDemand({
      id: "miterA",
      pinId: "p0",
      terminalKeyName: "11",
      origin: { x: 0, y: 5 },
      target: { x: 5, y: 10 },
      originSide: "WEST",
      targetSide: "WEST",
      actualStrokeMm: 0.55,
      reservedStrokeMm: 0.55,
      paintOrder: 0,
    });
    const makeMiterB = (corner: number): PlannedDemandRoute => {
      const demand = makeDemand({
        id: "miterB",
        pinId: "p1",
        terminalKeyName: "21",
        origin: { x: 20, y: 15 },
        target: { x: 15, y: corner },
        originSide: "EAST",
        targetSide: "EAST",
        actualStrokeMm: 0.55,
        reservedStrokeMm: 0.55,
        paintOrder: 1,
      });
      return {
        demand,
        points: [
          { x: 20, y: 15 },
          { x: corner, y: 15 },
          { x: corner, y: corner },
          { x: 15, y: corner },
        ],
        legacySafe: false,
      };
    };
    const routeA: PlannedDemandRoute = {
      demand: dA,
      points: [
        { x: 0, y: 5 },
        { x: 10, y: 5 },
        { x: 10, y: 10 },
        { x: 5, y: 10 },
      ],
      legacySafe: false,
    };
    const closeB = makeMiterB(10.603);
    expect(
      validateAttachmentPlan({
        demands: [dA, closeB.demand],
        routes: [routeA, closeB],
        obstacles: [],
        bounds,
        vertical: false,
      }).ok,
    ).toBe(false);

    // Corner at (10.764, 10.764): corner-to-corner distance = 0.214*sqrt(2) = 0.3026 mm >= 0.302 mm.
    const safeB = makeMiterB(10.764);
    const accepted = validateAttachmentPlan({
      demands: [dA, safeB.demand],
      routes: [routeA, safeB],
      obstacles: [],
      bounds,
      vertical: false,
    });
    expect(accepted.ok, accepted.violations.join("; ")).toBe(true);
  });

  it("rejects mixing a routed contact demand with an unrouted non-contact demand at the same physical origin", () => {
    const contact = makeDemand({
      id: "cA1",
      pinId: "p0",
      terminalKeyName: "A1",
      origin: { x: 10.5, y: 0 },
      target: { x: 10.5, y: 12 },
      paintOrder: 0,
    });
    const unroutedCoil: AttachmentDemand = {
      ...makeDemand({
        id: "coilA1",
        functionKey: "coil",
        rowIndex: 1,
        pinId: "p0",
        terminalKeyName: "A1",
        origin: { x: 10.5, y: 0 },
        target: { x: 24.5, y: 12 },
        paintOrder: 1,
      }),
      routable: false,
    };
    const legacyCoilObstacle: AttachmentObstacle = {
      id: "legacy-lead:coilA1:s0",
      kind: "non-contact-lead",
      segment: [
        { x: 10.5, y: 0 },
        { x: 10.5, y: 1 },
      ],
      halfStrokeMm: 0.4,
      clearanceMm: 0.302,
      allowedOriginKey: unroutedCoil.originKey,
    };
    const res = validateAttachmentPlan({
      demands: [contact, unroutedCoil],
      routes: [
        {
          demand: contact,
          points: [
            { x: 10.5, y: 0 },
            { x: 10.5, y: 12 },
          ],
          legacySafe: false,
        },
      ],
      obstacles: [legacyCoilObstacle],
      bounds,
      vertical: true,
    });
    expect(res.ok).toBe(false);
  });
});
