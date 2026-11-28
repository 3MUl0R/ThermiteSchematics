import { afterAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../src/sheets.js";
import {
  boxToBoxDistance,
  isOrthogonalSegment,
  perpendicularInteriorIntersection,
  polylineSegments,
  sweptOrthogonalSegmentBox,
} from "../src/symbols/circuit-attachment-geometry.js";
import type {
  AttachmentBox,
  AttachmentPoint,
  AttachmentSegment,
} from "../src/symbols/circuit-attachment-types.js";
import {
  compileRelayFixture,
  type RelayContactRowSpec,
} from "./circuit-attachment-fixtures.js";

const cleanups: (() => Promise<void>)[] = [];

afterAll(async () => {
  await Promise.all(cleanups.map((fn) => fn()));
});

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
  readonly sharedCoil: boolean;
  readonly contactsPerCommon: number;
}

interface ParsedLead {
  readonly originKey: string;
  readonly strokeMm: number;
  readonly segments: readonly AttachmentSegment[];
  readonly sweptBoxes: readonly AttachmentBox[];
  readonly knockouts: readonly { seg: AttachmentSegment; widthMm: number }[];
}

function parsePathPoints(d: string): AttachmentPoint[] {
  const pts: AttachmentPoint[] = [];
  for (const m of d.matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g))
    pts.push({ x: Number(m[1]), y: Number(m[2]) });
  return pts;
}

function parseEmittedAttachments(svg: string): ParsedLead[] {
  const out: ParsedLead[] = [];
  const groupRe =
    /<g data-terminal-attachment="([^"]+)" data-attachment-from="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g;
  for (const m of svg.matchAll(groupRe)) {
    const att = m[1] ?? "";
    const from = m[2] ?? "";
    const body = m[3] ?? "";
    const leadMatch = body.match(
      /<path data-electrical-role="terminal-lead" d="([^"]+)"[^>]*stroke-width="([^"]+)"/,
    );
    if (!leadMatch) continue;
    const pts = parsePathPoints(leadMatch[1] ?? "");
    const strokeMm = Number(leadMatch[2] ?? "0.35");
    const segs = polylineSegments(pts);
    const sweptBoxes = segs.map((s, i) =>
      sweptOrthogonalSegmentBox(s, strokeMm / 2, i > 0, i < segs.length - 1),
    );
    const knockouts: { seg: AttachmentSegment; widthMm: number }[] = [];
    for (const km of body.matchAll(
      /<path d="([^"]+)" fill="none" stroke="white" stroke-width="([^"]+)" stroke-linecap="butt"\/>/g,
    )) {
      const kPts = parsePathPoints(km[1] ?? "");
      const kSeg = polylineSegments(kPts)[0];
      if (kSeg) knockouts.push({ seg: kSeg, widthMm: Number(km[2] ?? "0") });
    }
    out.push({
      originKey: `${att}|${from}`,
      strokeMm,
      segments: segs,
      sweptBoxes,
      knockouts,
    });
  }
  return out;
}

function assertSvgGeometryAndClearance(
  svg: string,
  expectedLeads: number,
  label: string,
): void {
  const leads = parseEmittedAttachments(svg);
  expect(leads, `${label}: lead coverage`).toHaveLength(expectedLeads);
  // Every multi-branch origin must never retain legacy full-route 0.8 mm halos.
  expect(svg, `${label}: no legacy 0.8 mm halos`).not.toContain(
    'stroke="white" stroke-width=".8"',
  );
  const allKnockouts = leads.flatMap((l) => l.knockouts);
  for (const lead of leads) {
    expect(lead.segments.length, `${label}: non-empty path`).toBeGreaterThan(0);
    for (const seg of lead.segments)
      expect(isOrthogonalSegment(seg), `${label}: orthogonal`).toBe(true);
  }
  for (let i = 0; i < leads.length; i++) {
    const a = leads[i];
    if (!a) continue;
    for (let j = i + 1; j < leads.length; j++) {
      const b = leads[j];
      if (!b || a.originKey === b.originKey) continue;
      for (let sa = 0; sa < a.segments.length; sa++) {
        const segA = a.segments[sa];
        const boxA = a.sweptBoxes[sa];
        if (!segA || !boxA) continue;
        for (let sb = 0; sb < b.segments.length; sb++) {
          const segB = b.segments[sb];
          const boxB = b.sweptBoxes[sb];
          if (!segB || !boxB) continue;
          const dist = boxToBoxDistance(boxA, boxB);
          if (dist >= 0.3 - 1e-4) continue;
          const pt = perpendicularInteriorIntersection(segA, segB);
          expect(
            pt,
            `${label}: swept miter distance ${dist.toFixed(4)} < 0.30 mm without perpendicular crossing`,
          ).toBeDefined();
          if (!pt) continue;
          const hasKnockout = allKnockouts.some(
            (k) =>
              Math.hypot(
                (k.seg[0].x + k.seg[1].x) / 2 - pt.x,
                (k.seg[0].y + k.seg[1].y) / 2 - pt.y,
              ) <= 0.02 &&
              k.widthMm >= Math.min(a.strokeMm, b.strokeMm) + 0.6 - 1e-3,
          );
          expect(
            hasKnockout,
            `${label}: crossing at (${pt.x},${pt.y}) missing >=0.30 mm white knockout`,
          ).toBe(true);
        }
      }
    }
  }
}

function buildMatrixRows(
  tc: MatrixCase,
  rand: () => number,
): {
  rows: RelayContactRowSpec[];
  extraWires: Record<string, number>;
  jumpers: [string, string][];
  coilTerminals?: readonly [string, string];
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
  const coilTerminals =
    tc.sharedCoil && commons[0] ? ([commons[0], "A2"] as const) : undefined;
  return {
    rows,
    extraWires,
    jumpers,
    ...(coilTerminals ? { coilTerminals } : {}),
  };
}

/** Full N-common x flow x paper-size matrix (48 combinations) with varied layout, net mix & shared coil. */
function generatePropertyMatrix(): MatrixCase[] {
  const counts = [1, 2, 3, 4, 6, 8] as const;
  const flows = ["left-to-right", "top-to-bottom"] as const;
  const sizes = ["letter", "a4", "tabloid", "a3"] as const;
  const cases: MatrixCase[] = [];
  for (const [ci, commons] of counts.entries()) {
    for (const [fi, flow] of flows.entries()) {
      for (const [si, size] of sizes.entries()) {
        const layout = (ci + fi + si) % 2 === 0 ? "compact" : "standard";
        const orientation =
          commons >= 4 || (ci + si) % 2 === 0 ? "landscape" : "portrait";
        const crossSide = commons >= 6 || (ci + fi + si) % 3 === 1;
        const tieSameNet = commons >= 2 && (ci + fi + si) % 3 === 0;
        const longLabels = commons <= 3 && !crossSide && si % 2 === 0;
        const sharedCoil = (ci + fi + si) % 3 === 2;
        const contactsPerCommon = commons === 1 ? 3 : 2;
        cases.push({
          id: `m-${commons}c-${flow}-${size}-${layout}${sharedCoil ? "-coil" : ""}`,
          commons,
          flow,
          size,
          orientation,
          layout,
          crossSide,
          tieSameNet,
          longLabels,
          sharedCoil,
          contactsPerCommon,
        });
      }
    }
  }
  return cases;
}

describe("contact-attachment complete N x flow x paper-size property matrix", () => {
  const matrix = generatePropertyMatrix();

  it("covers all 48 (common count x flow x paper size) combinations with varied layout, net mix, shared coil, and SVG clearance verification", async () => {
    expect(matrix).toHaveLength(48);
    const rand = mulberry32(6672026);
    let renderedCount = 0;
    let sharedCoilRendered = 0;
    for (const tc of matrix) {
      const { rows, extraWires, jumpers, coilTerminals } = buildMatrixRows(
        tc,
        rand,
      );
      const f = await compileRelayFixture({
        name: tc.id,
        rows,
        extraWires,
        jumpers,
        includeCoil: tc.sharedCoil,
        ...(coilTerminals ? { coilTerminals } : {}),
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
      const mayRefuse =
        (tc.commons >= 8 && tc.flow === "left-to-right") ||
        (tc.commons >= 6 && (tc.size === "letter" || tc.size === "a4"));
      if (!a.ok) {
        expect(
          mayRefuse,
          `${tc.id}: unexpected refusal: ${a.error.message}`,
        ).toBe(true);
        expect(a.error.code, tc.id).toBe("R006");
        expect(a.error.reason, tc.id).toBe("unprintable-layout");
        continue;
      }
      renderedCount++;
      if (tc.sharedCoil) sharedCoilRendered++;
      expect(a.value.sheets.length, tc.id).toBeGreaterThanOrEqual(1);
      const expectedLeads = rows.length * 2 + (tc.sharedCoil ? 2 : 0);
      assertSvgGeometryAndClearance(
        a.value.sheets[0]?.svg ?? "",
        expectedLeads,
        tc.id,
      );
      if (tc.commons === 1 || tc.commons === 3 || tc.commons === 8) {
        const b = await renderSchematicPacket(f.ir, f.request);
        expect(b.ok, tc.id).toBe(true);
        if (b.ok)
          expect(a.value.sheets.map((s) => s.svg)).toEqual(
            b.value.sheets.map((s) => s.svg),
          );
      }
    }
    expect(renderedCount).toBeGreaterThanOrEqual(36);
    expect(sharedCoilRendered).toBeGreaterThanOrEqual(10);
  }, 60_000);
});
