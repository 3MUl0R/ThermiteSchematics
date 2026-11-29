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
import { compileRelayFixture } from "./circuit-attachment-fixtures.js";
import {
  buildMatrixFixtureOptions,
  generatePropertyMatrix,
  generateStressMatrix,
} from "./circuit-attachment-matrix.js";

const cleanups: (() => Promise<void>)[] = [];

afterAll(async () => {
  await Promise.all(cleanups.map((fn) => fn()));
});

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

function parseAppearanceAttachments(body: string): ParsedLead[] {
  const out: ParsedLead[] = [];
  const groupRe =
    /<g data-terminal-attachment="([^"]+)" data-attachment-from="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g;
  for (const m of body.matchAll(groupRe)) {
    const att = m[1] ?? "";
    const from = m[2] ?? "";
    const inner = m[3] ?? "";
    const leadMatch = inner.match(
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
    for (const km of inner.matchAll(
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

function splitOwnerAppearances(svg: string): string[] {
  const starts: number[] = [];
  for (const m of svg.matchAll(/<g data-device-uid="[^"]+"[^>]*>/g)) {
    const tag = m[0] ?? "";
    if (!tag.includes("data-circuit-functions=")) continue;
    if (m.index !== undefined) starts.push(m.index);
  }
  if (!starts.length) return [svg];
  return starts.map((s, i) => svg.slice(s, starts[i + 1] ?? svg.length));
}

function assertPairClearance(
  a: ParsedLead,
  b: ParsedLead,
  allKnockouts: readonly { seg: AttachmentSegment; widthMm: number }[],
  label: string,
): void {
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

function hasSharedOrigin(leads: readonly ParsedLead[]): boolean {
  const seen = new Set<string>();
  for (const lead of leads) {
    if (seen.has(lead.originKey)) return true;
    seen.add(lead.originKey);
  }
  return false;
}

function assertSvgGeometryAndClearance(
  svgs: readonly string[],
  expectedLeads: number,
  label: string,
): void {
  let totalLeads = 0;
  for (const svg of svgs) {
    for (const chunk of splitOwnerAppearances(svg)) {
      const leads = parseAppearanceAttachments(chunk);
      totalLeads += leads.length;
      if (hasSharedOrigin(leads))
        expect(chunk, `${label}: no legacy 0.8 mm halos`).not.toContain(
          'stroke="white" stroke-width=".8"',
        );
      const allKnockouts = leads.flatMap((l) => l.knockouts);
      for (const lead of leads) {
        expect(
          lead.segments.length,
          `${label}: non-empty path`,
        ).toBeGreaterThan(0);
        for (const seg of lead.segments)
          expect(isOrthogonalSegment(seg), `${label}: orthogonal`).toBe(true);
      }
      for (let i = 0; i < leads.length; i++) {
        const a = leads[i];
        if (!a) continue;
        for (let j = i + 1; j < leads.length; j++) {
          const b = leads[j];
          if (!b || a.originKey === b.originKey) continue;
          assertPairClearance(a, b, allKnockouts, label);
        }
      }
    }
  }
  expect(totalLeads, `${label}: lead coverage`).toBe(expectedLeads);
}

function assertFourContactCoveragePerCount(
  cases: readonly {
    readonly commons: number;
    readonly flow: "left-to-right" | "top-to-bottom";
    readonly contactsPerCommon: number;
  }[],
  expectedCounts: readonly number[],
  label: string,
): void {
  for (const count of expectedCounts) {
    const fourCases = cases.filter(
      (c) => c.commons === count && c.contactsPerCommon === 4,
    );
    expect(
      fourCases.length,
      `${label}: commons=${count} must have >=2 four-contact cases`,
    ).toBeGreaterThanOrEqual(2);
    expect(
      new Set(fourCases.map((c) => c.flow)),
      `${label}: commons=${count} four-contact cases must cover both flows`,
    ).toEqual(new Set(["left-to-right", "top-to-bottom"]));
  }
}

describe("contact-attachment complete 64-case + stress property matrix (#672)", () => {
  const matrix = generatePropertyMatrix();
  const stress = generateStressMatrix();

  it("covers all 64 (common counts 1-8 x LTR/TTB x letter/a4/tabloid/a3) with >=2 four-contact cases across both flows per count", async () => {
    expect(matrix).toHaveLength(64);
    expect(new Set(matrix.map((m) => m.commons)).size).toBe(8);
    assertFourContactCoveragePerCount(
      matrix,
      [1, 2, 3, 4, 5, 6, 7, 8],
      "matrix",
    );
    expect(new Set(matrix.map((m) => m.mixedFunction))).toEqual(
      new Set(["none", "coil", "channel", "interface", "source"]),
    );
    let renderedCount = 0;
    const mixedRendered = new Set<string>();
    for (const [idx, tc] of matrix.entries()) {
      const { options, expectedLeads } = buildMatrixFixtureOptions(tc, idx);
      const f = await compileRelayFixture(options);
      cleanups.push(f.cleanup);
      const a = await renderSchematicPacket(f.ir, f.request);
      if (!a.ok) {
        const isPageSizeRefusal =
          a.error.details?.attachmentCapacity === undefined;
        expect(
          tc.commons >= 6 || isPageSizeRefusal,
          `${tc.id}: unexpected attachment refusal on ${tc.commons} commons: ${a.error.message}`,
        ).toBe(true);
        expect(a.error.code, tc.id).toBe("R006");
        expect(a.error.reason, tc.id).toBe("unprintable-layout");
        continue;
      }
      renderedCount++;
      mixedRendered.add(tc.mixedFunction);
      expect(a.value.sheets.length, tc.id).toBeGreaterThanOrEqual(1);
      assertSvgGeometryAndClearance(
        a.value.sheets.map((s) => s.svg),
        expectedLeads,
        tc.id,
      );
      if (tc.commons === 1 || tc.commons === 5 || tc.commons === 8) {
        const b = await renderSchematicPacket(f.ir, f.request);
        expect(b.ok, tc.id).toBe(true);
        if (b.ok)
          expect(a.value.sheets.map((s) => s.svg)).toEqual(
            b.value.sheets.map((s) => s.svg),
          );
      }
    }
    expect(renderedCount).toBeGreaterThanOrEqual(48);
    expect(mixedRendered).toEqual(
      new Set(["none", "coil", "channel", "interface", "source"]),
    );
  }, 90_000);

  it("handles stress counts 12 and 16 with >=2 four-contact cases across both flows per count and bounded runtime", async () => {
    assertFourContactCoveragePerCount(stress, [12, 16], "stress");
    for (const [idx, tc] of stress.entries()) {
      const { options, expectedLeads } = buildMatrixFixtureOptions(
        tc,
        1000 + idx,
      );
      const f = await compileRelayFixture(options);
      cleanups.push(f.cleanup);
      const t0 = performance.now();
      const a = await renderSchematicPacket(f.ir, f.request);
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, `${tc.id}: bounded runtime`).toBeLessThan(5000);
      const b = await renderSchematicPacket(f.ir, f.request);
      expect(b.ok, `${tc.id}: deterministic outcome`).toBe(a.ok);
      if (!a.ok) {
        expect(a.error.code, tc.id).toBe("R006");
        expect(a.error.reason, tc.id).toBe("unprintable-layout");
        expect(a.error.details?.attachmentCapacity, tc.id).toBeDefined();
        if (!b.ok) expect(b.error.message, tc.id).toBe(a.error.message);
        continue;
      }
      assertSvgGeometryAndClearance(
        a.value.sheets.map((s) => s.svg),
        expectedLeads,
        tc.id,
      );
      if (b.ok)
        expect(a.value.sheets.map((s) => s.svg)).toEqual(
          b.value.sheets.map((s) => s.svg),
        );
    }
  }, 60_000);

  it("retains compatibility on all four 3ce1caee-passing dense cases from round-1 review (#672)", async () => {
    const compatCases = [
      {
        id: "m-6c-2r-left-to-right-tabloid-standard",
        seed: 42,
        commons: 6,
        flow: "left-to-right" as const,
        size: "tabloid" as const,
        layout: "standard" as const,
        tieSameNet: false,
      },
      {
        id: "m-7c-2r-left-to-right-a4-standard",
        seed: 49,
        commons: 7,
        flow: "left-to-right" as const,
        size: "a4" as const,
        layout: "standard" as const,
        tieSameNet: false,
      },
      {
        id: "m-7c-2r-top-to-bottom-a3-compact",
        seed: 55,
        commons: 7,
        flow: "top-to-bottom" as const,
        size: "a3" as const,
        layout: "compact" as const,
        tieSameNet: false,
      },
      {
        id: "stress-12c-top-to-bottom-tabloid-x",
        seed: 1001,
        commons: 12,
        flow: "top-to-bottom" as const,
        size: "tabloid" as const,
        layout: "compact" as const,
        tieSameNet: false,
      },
    ];
    for (const c of compatCases) {
      const { options, expectedLeads } = buildMatrixFixtureOptions(
        {
          id: c.id,
          commons: c.commons,
          flow: c.flow,
          size: c.size,
          orientation: "landscape",
          layout: c.layout,
          crossSide: true,
          tieSameNet: c.tieSameNet,
          longLabels: false,
          mixedFunction: "none",
          contactsPerCommon: 2,
        },
        c.seed,
      );
      const f = await compileRelayFixture(options);
      cleanups.push(f.cleanup);
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${c.id}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      expect(res.value.sheets, c.id).toHaveLength(1);
      assertSvgGeometryAndClearance(
        res.value.sheets.map((s) => s.svg),
        expectedLeads,
        c.id,
      );
    }
  }, 60_000);
});
