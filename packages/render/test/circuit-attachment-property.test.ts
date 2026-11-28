import { afterAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../src/sheets.js";
import {
  compileRelayFixture,
  type RelayContactRowSpec,
} from "./circuit-attachment-fixtures.js";

const cleanups: (() => Promise<void>)[] = [];

afterAll(async () => {
  await Promise.all(cleanups.map((fn) => fn()));
});

/** Seeded PRNG (mulberry32) for deterministic property-matrix generation. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MatrixCase {
  readonly id: string;
  readonly commons: number;
  readonly flow: "left-to-right" | "top-to-bottom";
  readonly size: "letter" | "a4" | "tabloid" | "a3";
  readonly orientation: "portrait" | "landscape";
  readonly layout: "compact" | "standard";
  readonly crossSide: boolean;
  readonly tieSameNet: boolean;
  readonly longLabels: boolean;
  readonly contactsPerCommon: number;
}

function buildMatrixRows(
  tc: MatrixCase,
  rand: () => number,
): {
  rows: RelayContactRowSpec[];
  extraWires: Record<string, number>;
  jumpers: [string, string][];
} {
  const rows: RelayContactRowSpec[] = [];
  const extraWires: Record<string, number> = {};
  const commons: string[] = [];
  for (let c = 0; c < tc.commons; c++) {
    const key = tc.longLabels
      ? `${c + 1}${String(c + 1).repeat(5)}`
      : String(c + 1);
    commons.push(key);
    if (tc.longLabels) extraWires[key] = 12;
  }
  let targetCounter = 20;
  let rowIdx = 0;
  for (let pass = 0; pass < tc.contactsPerCommon; pass++) {
    for (let c = 0; c < tc.commons; c++) {
      const common = commons[c];
      if (!common) continue;
      const other = String(targetCounter++);
      const state: "open" | "closed" =
        (rowIdx + (rand() > 0.5 ? 1 : 0)) % 2 === 0 ? "open" : "closed";
      const reverse = tc.crossSide && pass > 0;
      rows.push({
        key: `k${rowIdx++}`,
        state,
        terminals: reverse ? [other, common] : [common, other],
      });
    }
  }
  const jumpers: [string, string][] = [];
  if (tc.tieSameNet && commons.length >= 2 && commons[0] && commons[1])
    jumpers.push([commons[0], commons[1]]);
  return { rows, extraWires, jumpers };
}

function generatePropertyMatrix(): MatrixCase[] {
  const flows = ["left-to-right", "top-to-bottom"] as const;
  const sizes = ["letter", "a4", "tabloid", "a3"] as const;
  const cases: MatrixCase[] = [];
  let idx = 0;
  for (const commons of [1, 2, 3, 4, 6, 8]) {
    for (const flow of flows) {
      const size =
        commons >= 6
          ? (sizes[2 + (idx % 2)] ?? "tabloid")
          : (sizes[idx % sizes.length] ?? "letter");
      const orientation =
        commons >= 4 ? "landscape" : idx % 2 === 0 ? "landscape" : "portrait";
      const layout = idx % 2 === 0 ? "compact" : "standard";
      const crossSide = commons <= 4 ? idx % 2 === 1 : true;
      const tieSameNet = commons >= 2 && idx % 3 === 0;
      const longLabels = commons <= 3 && !crossSide;
      const contactsPerCommon = commons === 1 ? 4 : commons <= 2 ? 3 : 2;
      cases.push({
        id: `m-${commons}c-${flow}-${size}-${orientation}-${layout}`,
        commons,
        flow,
        size,
        orientation,
        layout,
        crossSide,
        tieSameNet,
        longLabels,
        contactsPerCommon,
      });
      idx++;
    }
  }
  return cases;
}

describe("contact-attachment seeded property matrix", () => {
  const matrix = generatePropertyMatrix();

  it("renders all seeded N-common x flow x paper x net-mix combinations safely and deterministically", async () => {
    const rand = mulberry32(6672026);
    for (const tc of matrix) {
      const { rows, extraWires, jumpers } = buildMatrixRows(tc, rand);
      const f = await compileRelayFixture({
        name: tc.id,
        rows,
        extraWires,
        jumpers,
        flow: tc.flow,
        layout: tc.layout,
        page: {
          size: tc.size,
          orientation: tc.orientation,
          marginMm: 10,
        },
      });
      cleanups.push(f.cleanup);
      const a = await renderSchematicPacket(f.ir, f.request);
      const mustFit = !(tc.commons >= 8 && tc.flow === "left-to-right");
      if (mustFit) {
        expect(a.ok, `${tc.id}: ${a.ok ? "" : a.error.message}`).toBe(true);
      } else if (!a.ok) {
        expect(a.error.code).toBe("R006");
        expect(a.error.reason).toBe("unprintable-layout");
        continue;
      }
      if (!a.ok) continue;
      expect(a.value.sheets.length, tc.id).toBeGreaterThanOrEqual(1);
      // Verify determinism on representative cases (N=1, N=3, N=8).
      if (tc.commons === 1 || tc.commons === 3 || tc.commons === 8) {
        const b = await renderSchematicPacket(f.ir, f.request);
        expect(b.ok).toBe(true);
        if (b.ok)
          expect(a.value.sheets.map((s) => s.svg)).toEqual(
            b.value.sheets.map((s) => s.svg),
          );
      }
    }
  });
});
