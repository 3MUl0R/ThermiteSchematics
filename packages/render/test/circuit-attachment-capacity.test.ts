import { afterAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../src/sheets.js";
import {
  subtractIntervals,
  trackCapacity,
} from "../src/symbols/circuit-attachment-bands.js";
import {
  attachmentPlanFingerprint,
  collectAttachmentDemands,
  collectAttachmentObstacles,
  type AttachmentOwnerLike,
} from "../src/symbols/circuit-attachment-plan.js";
import { assignAttachmentTracks } from "../src/symbols/circuit-attachment-tracks.js";
import { ATTACHMENT_TRACK_PITCH_MM } from "../src/symbols/circuit-attachment-types.js";
import { compileRelayFixture } from "./circuit-attachment-fixtures.js";

const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => {
  await Promise.all(cleanups.map((fn) => fn()));
});

const UID = "20000000-0000-4000-8000-000000000001";
const term = (terminalKey: string) => ({ deviceUid: UID, terminalKey });
const pinLabel = (p: { readonly label?: string; readonly outside?: number }) =>
  `${p.label ?? ""}${p.outside ? ` [+${p.outside}]` : ""}`;

function makeRow(
  key: string,
  a: string,
  b: string,
): AttachmentOwnerLike["rows"][number] {
  return {
    f: {
      id: { deviceUid: UID, functionKey: key },
      kind: "contact",
      terminals: [term(a), term(b)],
    },
    mark: "contact-no",
  };
}

function makePin(
  id: string,
  key: string,
  x: number,
  y: number,
  side: "NORTH" | "SOUTH",
): AttachmentOwnerLike["pins"][number] {
  return { id, terminal: term(key), x, y, side, label: key, outside: 0 };
}

function crampedOwner(height: number): {
  node: AttachmentOwnerLike;
  centers: { x: number; y: number }[];
} {
  const node: AttachmentOwnerLike = {
    id: "n0",
    width: 40,
    height,
    boundary: false,
    type: { symbol: "thermite:relay" },
    sourceTerminalKeys: [],
    rows: [
      makeRow("c1", "11", "12"),
      makeRow("c2", "21", "22"),
      makeRow("c3", "11", "14"),
      makeRow("c4", "21", "24"),
    ],
    pins: [
      makePin("p0", "11", 10, 0, "NORTH"),
      makePin("p1", "12", 10, height, "SOUTH"),
      makePin("p2", "21", 17, 0, "NORTH"),
      makePin("p3", "22", 17, height, "SOUTH"),
      makePin("p4", "14", 24, height, "SOUTH"),
      makePin("p5", "24", 31, height, "SOUTH"),
    ],
  };
  const cy = height / 2;
  return {
    node,
    centers: [
      { x: 10, y: cy },
      { x: 17, y: cy },
      { x: 24, y: cy },
      { x: 31, y: cy },
    ],
  };
}

describe("circuit-attachment-capacity refusal and band math", () => {
  it("counts exact complete 0.90 mm pitch slots and rejects 0.001 mm deficit", () => {
    expect(trackCapacity([[0, 0]], ATTACHMENT_TRACK_PITCH_MM)).toBe(1);
    expect(trackCapacity([[0, 0.899]], ATTACHMENT_TRACK_PITCH_MM)).toBe(1);
    expect(trackCapacity([[0, 0.9]], ATTACHMENT_TRACK_PITCH_MM)).toBe(2);
    expect(trackCapacity([[0, 2.699]], ATTACHMENT_TRACK_PITCH_MM)).toBe(3);
    expect(trackCapacity([[0, 2.7]], ATTACHMENT_TRACK_PITCH_MM)).toBe(4);
    expect(
      subtractIntervals(
        [[0, 10]],
        [
          [2, 4],
          [6, 8],
        ],
      ),
    ).toEqual([
      [0, 2],
      [4, 6],
      [8, 10],
    ]);
  });

  it("fails closed atomically with structured capacity evidence when no band fits", () => {
    // Height 12 mm leaves cy=6, mark top=1.87 -> neither above nor below NORTH label fits.
    const { node, centers } = crampedOwner(12);
    const input = {
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
    };
    const demands = collectAttachmentDemands(input);
    const obstacles = collectAttachmentObstacles(input, demands);
    const res = assignAttachmentTracks({
      deviceUid: UID,
      designation: "R1",
      fingerprint: attachmentPlanFingerprint(input),
      width: node.width,
      height: node.height,
      vertical: true,
      centers,
      demands,
      obstacles,
    });
    expect(res.kind).toBe("capacity-failure");
    if (res.kind === "capacity-failure") {
      expect(res.failure.stage).toBe("body");
      expect(res.failure.deviceUid).toBe(UID);
      expect(res.failure.designation).toBe("R1");
      expect(res.failure.requiredTracks).toBeGreaterThanOrEqual(2);
      expect(res.failure.reason).toContain("R1");
    }
  });

  it("reports search-assignments budget and configured value when searchBudget is exhausted (#672)", () => {
    const { node, centers } = crampedOwner(32);
    const input = {
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
    };
    const demands = collectAttachmentDemands(input);
    const obstacles = collectAttachmentObstacles(input, demands);
    const res = assignAttachmentTracks({
      deviceUid: UID,
      designation: "R1",
      fingerprint: attachmentPlanFingerprint(input),
      width: node.width,
      height: node.height,
      vertical: true,
      centers,
      demands,
      obstacles,
      searchBudget: 1,
    });
    expect(res.kind).toBe("capacity-failure");
    if (res.kind === "capacity-failure") {
      expect(res.failure.stage).toBe("search-limit");
      expect(res.failure.exhaustedBudget).toEqual({
        kind: "search-assignments",
        limit: 1,
      });
      expect(res.failure.reason).toContain("search assignments");
      expect(res.failure.reason).toContain("(1)");
    }
  });

  it("reports candidate-attempts budget and configured value when candidateAttemptBudget is exhausted (#672)", () => {
    const { node, centers } = crampedOwner(32);
    const input = {
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
    };
    const demands = collectAttachmentDemands(input);
    const obstacles = collectAttachmentObstacles(input, demands);
    const res = assignAttachmentTracks({
      deviceUid: UID,
      designation: "R1",
      fingerprint: attachmentPlanFingerprint(input),
      width: node.width,
      height: node.height,
      vertical: true,
      centers,
      demands,
      obstacles,
      candidateAttemptBudget: 1,
    });
    expect(res.kind).toBe("capacity-failure");
    if (res.kind === "capacity-failure") {
      expect(res.failure.stage).toBe("search-limit");
      expect(res.failure.exhaustedBudget).toEqual({
        kind: "candidate-attempts",
        limit: 1,
      });
      expect(res.failure.reason).toContain("candidate attempts");
      expect(res.failure.reason).toContain("(1)");
      expect(res.failure.reason).not.toContain("(4096)");
    }
  });

  it("reports validation-operations budget and configured value when validationBudget is exhausted (#672)", () => {
    const { node, centers } = crampedOwner(32);
    const input = {
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
    };
    const demands = collectAttachmentDemands(input);
    const obstacles = collectAttachmentObstacles(input, demands);
    const res = assignAttachmentTracks({
      deviceUid: UID,
      designation: "R1",
      fingerprint: attachmentPlanFingerprint(input),
      width: node.width,
      height: node.height,
      vertical: true,
      centers,
      demands,
      obstacles,
      validationBudget: 1,
    });
    expect(res.kind).toBe("capacity-failure");
    if (res.kind === "capacity-failure") {
      expect(res.failure.stage).toBe("search-limit");
      expect(res.failure.exhaustedBudget).toEqual({
        kind: "validation-operations",
        limit: 1,
      });
      expect(res.failure.reason).toContain("validation operations");
      expect(res.failure.reason).toContain("(1)");
      expect(res.failure.reason).not.toContain("(4096)");
    }
  });

  it("counts every inner verifier operation against the validation budget (#672)", () => {
    const { node, centers } = crampedOwner(32);
    const input = {
      node,
      centers,
      vertical: true,
      oneSided: () => false,
      pinLabel,
    };
    const demands = collectAttachmentDemands(input);
    const obstacles = collectAttachmentObstacles(input, demands);
    const solved = assignAttachmentTracks({
      deviceUid: UID,
      designation: "R1",
      fingerprint: attachmentPlanFingerprint(input),
      width: node.width,
      height: node.height,
      vertical: true,
      centers,
      demands,
      obstacles,
    });
    expect(solved.kind).toBe("ok");
    if (solved.kind !== "ok") return;
    // Inner verifier ops include finalizePlan obstacle/crossing checks and crossing environment sweeps,
    // strictly exceeding a small outer-pair count.
    expect(solved.metrics.validationOps).toBeGreaterThan(obstacles.length);
    const tightened = assignAttachmentTracks({
      deviceUid: UID,
      designation: "R1",
      fingerprint: attachmentPlanFingerprint(input),
      width: node.width,
      height: node.height,
      vertical: true,
      centers,
      demands,
      obstacles,
      validationBudget: Math.max(1, solved.metrics.validationOps - 1),
    });
    expect(tightened.kind).toBe("capacity-failure");
    if (tightened.kind === "capacity-failure") {
      expect(tightened.failure.stage).toBe("search-limit");
      expect(tightened.failure.exhaustedBudget?.kind).toBe(
        "validation-operations",
      );
    }
  });

  it("resolves 17 dense cross-side commons on compact TTB within a 5 s budget", async () => {
    const rows = [];
    for (let i = 1; i <= 17; i++)
      rows.push({
        key: `a${i}`,
        state: "open" as const,
        terminals: [`${i}`, `${50 + i}`] as const,
      });
    for (let i = 1; i <= 17; i++)
      rows.push({
        key: `b${i}`,
        state: "open" as const,
        terminals: [`${100 + i}`, `${i}`] as const,
      });
    const f = await compileRelayFixture({
      name: "stress-17-cross-ttb",
      rows,
      flow: "top-to-bottom",
      layout: "compact",
      page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
    });
    cleanups.push(f.cleanup);
    const t0 = performance.now();
    const res = await renderSchematicPacket(f.ir, f.request);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(5000);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("R006");
      expect(res.error.reason).toBe("unprintable-layout");
      expect(res.error.details?.attachmentCapacity).toBeDefined();
    }
  });
});
