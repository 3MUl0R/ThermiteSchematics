import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../../packages/render/dist/sheets.js";
import { compileRelayFixture } from "../../packages/render/test/circuit-attachment-fixtures.ts";
import {
  buildMatrixFixtureOptions,
  generatePropertyMatrix,
  selectStratifiedPaintedSubset,
} from "../../packages/render/test/circuit-attachment-matrix.ts";
import { drawingContextOptions, launch } from "./browser.mjs";
import {
  checkProvenanceRasterSeparation,
  measurePaintedAttachments,
} from "./contact-attachment-paint-oracle.mjs";

let browser, page;
const cleanups = [];

beforeAll(async () => {
  browser = await launch();
  page = await (
    await browser.newContext({ ...drawingContextOptions, deviceScaleFactor: 4 })
  ).newPage();
});

afterAll(async () => {
  await browser?.close();
  await Promise.all(cleanups.map((fn) => fn()));
});

async function assertSheetPaintedOracle(svg, ir, r1Uid, label) {
  const m = await measurePaintedAttachments(page, svg, ir, r1Uid);
  const r = await checkProvenanceRasterSeparation(page, svg, ir, r1Uid);
  expect(m.native.error, label).toBeUndefined();
  expect(m.native.measuredLeads, label).toBe(m.native.emittedAttachments);
  expect(m.native.unmeasuredLeads ?? 0, label).toBe(0);
  expect(m.native.invisibleLeads, label).toBe(0);
  expect(m.native.markViolations, label).toBe(0);
  expect(m.crossings, label).toHaveLength(0);
  expect(m.dq13Attach.findings, label).toHaveLength(0);
  for (const rep of m.native.rayReports) {
    expect(rep.foreignContacts, `${label} ${rep.att}`).toBe(0);
    expect(rep.foreignOriginContacts, `${label} ${rep.att}`).toBe(0);
    expect(rep.unauthorizedGaps, `${label} ${rep.att}`).toBe(0);
    if (rep.minWhiteMarginMm !== null)
      expect(
        rep.minWhiteMarginMm,
        `${label} ${rep.att}`,
      ).toBeGreaterThanOrEqual(0.3);
  }
  expect(r.error, label).toBeUndefined();
  expect(r.measuredLeads, label).toBe(m.native.measuredLeads);
  expect(r.adjacentDistinctOriginPixels, label).toBe(0);
  expect(r.adjacentDistinctNetPixels, label).toBe(0);
  expect(r.missingOriginColors, label).toBe(0);
  expect(r.unpaintedLeads, label).toBe(0);
  return m.native.measuredLeads;
}

describe("contact-attachment 64-case property matrix (Chromium painted continuity & clearance)", () => {
  const matrix = generatePropertyMatrix();
  const subset = selectStratifiedPaintedSubset(matrix);

  it("verifies painted continuity, visibility, provenance pixels, and >=0.30 mm clearance across deterministic 32-case stratified subset (#672)", async () => {
    expect(matrix).toHaveLength(64);
    expect(subset).toHaveLength(32);
    const t0 = performance.now();
    let totalLeadsAudited = 0;
    const auditedCommons = new Set();
    const auditedSizes = new Set();
    const auditedFlows = new Set();
    const auditedMixed = new Set();
    const fourContactCommons = new Set();
    let fourContactCases = 0;
    for (const { idx, tc } of subset) {
      const { options, expectedLeads } = buildMatrixFixtureOptions(tc, idx);
      const f = await compileRelayFixture(options);
      cleanups.push(f.cleanup);
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${tc.id}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      const r1 = f.ir.devices.find((d) => d.designation === "R1");
      let caseLeads = 0;
      for (const sheet of res.value.sheets) {
        const label = `${tc.id}:s${sheet.number}`;
        caseLeads += await assertSheetPaintedOracle(
          sheet.svg,
          f.ir,
          r1.uid,
          label,
        );
      }
      expect(caseLeads, tc.id).toBe(expectedLeads);
      totalLeadsAudited += caseLeads;
      auditedCommons.add(tc.commons);
      auditedSizes.add(tc.size);
      auditedFlows.add(tc.flow);
      auditedMixed.add(tc.mixedFunction);
      if (tc.contactsPerCommon === 4) {
        fourContactCases++;
        fourContactCommons.add(tc.commons);
      }
    }
    const elapsedMs = Math.round(performance.now() - t0);
    console.log(
      `[property-matrix-browser] stratified=${subset.length}/64 leads=${totalLeadsAudited} fourContact=${fourContactCases} elapsedMs=${elapsedMs}`,
    );
    expect(auditedCommons.size).toBe(8);
    expect(fourContactCommons.size).toBe(8);
    expect(auditedSizes.size).toBe(4);
    expect(auditedFlows.size).toBe(2);
    expect(fourContactCases).toBeGreaterThanOrEqual(16);
    expect(auditedMixed).toEqual(
      new Set(["none", "coil", "channel", "interface", "source"]),
    );
  }, 300_000);
});
