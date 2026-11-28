import { describe, expect, it } from "vitest";
import type { IrFunction } from "@thermite/compiler";
import {
  attachmentPlanFingerprint,
  collectAttachmentDemands,
  collectAttachmentObstacles,
  type AttachmentOwnerLike,
} from "../src/symbols/circuit-attachment-plan.js";
import { assignAttachmentTracks } from "../src/symbols/circuit-attachment-tracks.js";
import { validateAttachmentPlan } from "../src/symbols/circuit-attachment-clearance.js";
import {
  crossSideCommonRows,
  eightCrossSideRows,
  sixAlternatingCommonRows,
  type RelayContactRowSpec,
} from "./circuit-attachment-fixtures.js";
import {
  lateralPinClearanceWidth,
  verticalPinClearanceHeight,
} from "../src/circuit/pin-clearance.js";
import { measure, TERMINAL_TEXT_SIZE } from "../src/symbols/circuit-text.js";
import type { FunctionRow, Pin } from "../src/circuit/types.js";

const UID = "20000000-0000-4000-8000-000000000001";
const pinLabel = (p: { readonly label?: string; readonly outside?: number }) =>
  `${p.label ?? ""}${p.outside ? ` [+${p.outside}]` : ""}`;

function buildRawRowsAndPins(
  rowsSpec: readonly RelayContactRowSpec[],
  outsideByKey: Readonly<Record<string, number>>,
): { rows: FunctionRow[]; pins: Pin[] } {
  const pitch = 7;
  const rows: FunctionRow[] = [];
  const pins: Pin[] = [];
  for (const [i, spec] of rowsSpec.entries()) {
    const center = 6 + (i + 0.5) * pitch;
    const f: IrFunction = {
      id: { deviceUid: UID, functionKey: spec.key },
      kind: "contact",
      terminals: [
        { deviceUid: UID, terminalKey: spec.terminals[0] },
        { deviceUid: UID, terminalKey: spec.terminals[1] },
      ],
    };
    const mark = spec.state === "closed" ? "contact-nc" : "contact-no";
    rows.push({ f, mark, start: i, slots: 1, center });
    for (const [ei, tk] of spec.terminals.entries()) {
      if (pins.some((p) => p.terminal.terminalKey === tk)) continue;
      pins.push({
        id: `n0p${pins.length}`,
        terminal: { deviceUid: UID, terminalKey: tk },
        x: 0,
        y: center,
        side: ei === 0 ? "WEST" : "EAST",
        label: tk,
        outside: outsideByKey[tk] ?? 0,
      });
    }
  }
  return { rows, pins };
}

function buildVerticalSyntheticNode(
  rows: FunctionRow[],
  pins: Pin[],
  width: number,
  bodyHeight: number,
): { node: AttachmentOwnerLike; centers: { x: number; y: number }[] } {
  const pitch = 7;
  let scale = 1;
  for (const side of ["WEST", "EAST"] as const) {
    const ordered = pins
      .filter((p) => p.side === side)
      .sort((a, b) => a.y - b.y);
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i - 1],
        b = ordered[i];
      if (!a || !b) continue;
      scale = Math.max(
        scale,
        (measure(pinLabel(a), TERMINAL_TEXT_SIZE) + 2) / (b.y - a.y),
      );
    }
  }
  const leftBound = Math.min(0, ...rows.map((r) => r.center * scale - 4));
  const rightBound = Math.max(
    bodyHeight * scale,
    ...rows.map((r) => r.center * scale + 4),
    ...pins.map(
      (p) => p.y * scale + 1 + measure(pinLabel(p), TERMINAL_TEXT_SIZE),
    ),
  );
  const offset = 1 - leftBound;
  const vWidth = rightBound - leftBound + 2;
  const vHeight = Math.max(
    width + 6,
    verticalPinClearanceHeight(
      pins,
      rows,
      pitch,
      false,
      pinLabel,
      { verticalOffsetX: offset, verticalScaleX: scale },
      0,
    ),
  );
  for (const p of pins) {
    p.x = p.y * scale + offset;
    p.y = p.side === "WEST" ? 0 : vHeight;
    p.side = p.side === "WEST" ? "NORTH" : "SOUTH";
  }
  const centers = rows.map((r) => ({
    x: r.center * scale + offset,
    y: vHeight / 2,
  }));
  return {
    node: {
      id: "n0",
      width: vWidth,
      height: vHeight,
      boundary: false,
      type: { symbol: "thermite:relay" },
      sourceTerminalKeys: [],
      rows,
      pins,
    },
    centers,
  };
}

function buildSyntheticNode(
  rowsSpec: readonly RelayContactRowSpec[],
  vertical: boolean,
  outsideByKey: Readonly<Record<string, number>> = {},
): { node: AttachmentOwnerLike; centers: { x: number; y: number }[] } {
  const pitch = 7;
  const { rows, pins } = buildRawRowsAndPins(rowsSpec, outsideByKey);
  const leftW = Math.max(
    0,
    ...pins
      .filter((p) => p.side === "WEST")
      .map((p) => measure(pinLabel(p), TERMINAL_TEXT_SIZE)),
  );
  const rightW = Math.max(
    0,
    ...pins
      .filter((p) => p.side === "EAST")
      .map((p) => measure(pinLabel(p), TERMINAL_TEXT_SIZE)),
  );
  let width = Math.max(26, leftW + rightW + 14);
  if (!vertical)
    width = Math.max(
      width,
      lateralPinClearanceWidth(pins, rows, pitch, false, pinLabel),
    );
  const bodyHeight = 6 + rowsSpec.length * pitch;
  if (vertical)
    return buildVerticalSyntheticNode(rows, pins, width, bodyHeight);
  for (const p of pins) {
    p.x = p.side === "WEST" ? 0 : width;
    p.y -= 4;
  }
  const centers = rows.map((r) => ({ x: width / 2, y: r.center - 4 }));
  return {
    node: {
      id: "n0",
      width,
      height: bodyHeight - 2,
      boundary: false,
      type: { symbol: "thermite:relay" },
      sourceTerminalKeys: [],
      rows,
      pins,
    },
    centers,
  };
}

function solveAndAssert(
  name: string,
  rows: readonly RelayContactRowSpec[],
  vertical: boolean,
  outsideByKey: Readonly<Record<string, number>> = {},
) {
  const { node, centers } = buildSyntheticNode(rows, vertical, outsideByKey);
  const input = {
    node,
    centers,
    vertical,
    oneSided: () => false,
    pinLabel,
    includeBothNorthBaselines: true,
  };
  const demands = collectAttachmentDemands(input);
  const obstacles = collectAttachmentObstacles(input, demands);
  const fingerprint = attachmentPlanFingerprint(input);
  const res = assignAttachmentTracks({
    deviceUid: UID,
    designation: "R1",
    fingerprint,
    width: node.width,
    height: node.height,
    vertical,
    centers,
    demands,
    obstacles,
  });
  expect(
    res.kind,
    `${name} failed: ${res.kind === "capacity-failure" ? res.failure.reason : ""}`,
  ).toBe("ok");
  if (res.kind !== "ok") throw new Error(res.failure.reason);
  const verified = validateAttachmentPlan({
    demands,
    routes: res.routes,
    obstacles,
    bounds: { left: 0, right: node.width, top: 0, bottom: node.height },
    vertical,
    legacyMode: res.variant === "legacy",
  });
  expect(verified.ok, verified.violations.join("; ")).toBe(true);
  return res;
}

describe("circuit-attachment-tracks allocator on reviewer geometries", () => {
  it("preserves legacy byte-identical variant for a single straight contact", () => {
    const plan = solveAndAssert(
      "single-straight-ttb",
      [{ key: "c1", state: "open", terminals: ["13", "14"] }],
      true,
    );
    expect(plan.variant).toBe("legacy");
  });

  it("routes DOL R1-style common 11 [+1] without label crossings", () => {
    const plan = solveAndAssert(
      "dol-r1-ttb",
      [
        { key: "c1", state: "closed", terminals: ["11", "12"] },
        { key: "c2", state: "open", terminals: ["11", "14"] },
      ],
      true,
      { "11": 1 },
    );
    expect(plan.variant).toBe("routed");
    expect(plan.crossings).toHaveLength(0);
  });

  it("routes alternating two-common [+12] TTB safely", () => {
    const plan = solveAndAssert(
      "alternating-2-ttb",
      [
        { key: "c1", state: "closed", terminals: ["111111", "12"] },
        { key: "c2", state: "open", terminals: ["333333", "14"] },
        { key: "c3", state: "closed", terminals: ["111111", "16"] },
        { key: "c4", state: "open", terminals: ["333333", "18"] },
      ],
      true,
      { "111111": 12, "333333": 12 },
    );
    expect(plan.variant).toBe("routed");
  });

  it("routes four contacts sharing one common 111111 [+12] TTB unnotched", () => {
    const plan = solveAndAssert(
      "four-contact-111111-ttb",
      [
        { key: "c1", state: "closed", terminals: ["111111", "12"] },
        { key: "c2", state: "open", terminals: ["111111", "14"] },
        { key: "c3", state: "closed", terminals: ["111111", "16"] },
        { key: "c4", state: "open", terminals: ["111111", "18"] },
      ],
      true,
      { "111111": 12 },
    );
    expect(plan.variant).toBe("routed");
    expect(plan.crossings).toHaveLength(0);
  });

  it("routes six alternating rows across three commons [+12] in both LTR and TTB", () => {
    const rows = sixAlternatingCommonRows();
    const out = { "111111": 12, "333333": 12, "555555": 12 };
    expect(solveAndAssert("six-3-ltr", rows, false, out).variant).toBe(
      "routed",
    );
    expect(solveAndAssert("six-3-ttb", rows, true, out).variant).toBe("routed");
  });

  it("routes reverse common (11,14)/(12,11) in both LTR and TTB", () => {
    const rows: RelayContactRowSpec[] = [
      { key: "no", state: "open", terminals: ["11", "14"] },
      { key: "nc", state: "closed", terminals: ["12", "11"] },
    ];
    expect(solveAndAssert("reverse-ltr", rows, false).variant).toBe("routed");
    expect(solveAndAssert("reverse-ttb", rows, true).variant).toBe("routed");
  });

  it("routes three and four cross-side commons in both LTR and TTB", () => {
    expect(
      solveAndAssert("cross3-ltr", crossSideCommonRows(3), false).variant,
    ).toBe("routed");
    expect(
      solveAndAssert("cross3-ttb", crossSideCommonRows(3), true).variant,
    ).toBe("routed");
    expect(
      solveAndAssert("cross4-ltr", crossSideCommonRows(4), false).variant,
    ).toBe("routed");
    expect(
      solveAndAssert("cross4-ttb", crossSideCommonRows(4), true).variant,
    ).toBe("routed");
  });

  it("routes eight cross-side commons (16 NO rows) in TTB and is deterministic", () => {
    const rows = eightCrossSideRows();
    const a = solveAndAssert("cross8-ttb-a", rows, true);
    const b = solveAndAssert("cross8-ttb-b", rows, true);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(solveAndAssert("cross8-ltr", rows, false).variant).toBe("routed");
  });

  it("routes four commons on NORTH and mirrored SOUTH faces in TTB", () => {
    const northRows: RelayContactRowSpec[] = [
      { key: "c1", state: "open", terminals: ["11", "12"] },
      { key: "c2", state: "closed", terminals: ["21", "22"] },
      { key: "c3", state: "open", terminals: ["31", "32"] },
      { key: "c4", state: "closed", terminals: ["41", "42"] },
      { key: "c5", state: "open", terminals: ["11", "14"] },
      { key: "c6", state: "closed", terminals: ["21", "24"] },
      { key: "c7", state: "open", terminals: ["31", "34"] },
      { key: "c8", state: "closed", terminals: ["41", "44"] },
    ];
    const southRows: RelayContactRowSpec[] = northRows.map((r) => ({
      ...r,
      terminals: [r.terminals[1], r.terminals[0]],
    }));
    expect(solveAndAssert("four-north-ttb", northRows, true).variant).toBe(
      "routed",
    );
    expect(solveAndAssert("four-south-ttb", southRows, true).variant).toBe(
      "routed",
    );
  });
});
