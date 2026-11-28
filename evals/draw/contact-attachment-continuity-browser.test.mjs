import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../../packages/render/dist/sheets.js";
import {
  compileRelayFixture,
  sixAlternatingCommonRows,
} from "../../packages/render/test/circuit-attachment-fixtures.ts";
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

async function runFixture(options) {
  const f = await compileRelayFixture(options);
  cleanups.push(f.cleanup);
  const res = await renderSchematicPacket(f.ir, f.request);
  expect(res.ok, res.ok ? "" : res.error.message).toBe(true);
  if (!res.ok) throw new Error(res.error.message);
  const r1 = f.ir.devices.find((d) => d.designation === "R1");
  return {
    f,
    svg: res.value.sheets[0].svg,
    r1Uid: r1.uid,
    sheets: res.value.sheets.length,
  };
}

describe("contact-attachment continuity & label clearance (Chromium oracle)", () => {
  it("clears R1 11 [+1] with zero label crossings and continuous branches", async () => {
    const { f, svg, r1Uid } = await runFixture({
      name: "dol-r1-equiv",
      rows: [
        { key: "contact12", state: "closed", terminals: ["11", "12"] },
        { key: "contact14", state: "open", terminals: ["11", "14"] },
      ],
      extraWires: { 11: 1 },
      includeCoil: true,
      flow: "top-to-bottom",
    });
    const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
    expect(m.crossings).toHaveLength(0);
    expect(m.dq13Attach.findings).toHaveLength(0);
    for (const r of m.native.rayReports) {
      expect(r.foreignContacts).toBe(0);
      expect(r.unauthorizedGaps).toBe(0);
    }
  });

  it("renders four contacts sharing 111111 [+12] with zero notches", async () => {
    const { f, svg, r1Uid } = await runFixture({
      name: "four-contact-111111",
      rows: [
        { key: "c1", state: "closed", terminals: ["111111", "12"] },
        { key: "c2", state: "open", terminals: ["111111", "14"] },
        { key: "c3", state: "closed", terminals: ["111111", "16"] },
        { key: "c4", state: "open", terminals: ["111111", "18"] },
      ],
      extraWires: { 111111: 12 },
      flow: "top-to-bottom",
    });
    const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
    expect(m.crossings).toHaveLength(0);
    expect(m.dq13Attach.findings).toHaveLength(0);
    for (const r of m.native.rayReports) {
      expect(r.foreignContacts).toBe(0);
      expect(r.unauthorizedGaps).toBe(0);
    }
  });

  it("renders alternating 111111 / 333333 [+12] TTB with >=0.30 mm crossing white gap", async () => {
    const { f, svg, r1Uid } = await runFixture({
      name: "alternating-2-ttb",
      rows: [
        { key: "c1", state: "closed", terminals: ["111111", "12"] },
        { key: "c2", state: "open", terminals: ["333333", "14"] },
        { key: "c3", state: "closed", terminals: ["111111", "16"] },
        { key: "c4", state: "open", terminals: ["333333", "18"] },
      ],
      extraWires: { 111111: 12, 333333: 12 },
      flow: "top-to-bottom",
    });
    const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
    expect(m.crossings).toHaveLength(0);
    expect(m.dq13Attach.findings).toHaveLength(0);
    for (const r of m.native.rayReports) {
      expect(r.foreignContacts).toBe(0);
      expect(r.unauthorizedGaps).toBe(0);
      if (r.minWhiteMarginMm !== null)
        expect(r.minWhiteMarginMm).toBeGreaterThanOrEqual(0.28);
    }
    const raster = await checkProvenanceRasterSeparation(
      page,
      svg,
      f.ir,
      r1Uid,
    );
    expect(raster.adjacentDistinctNetPixels).toBe(0);
  });

  it("renders six alternating rows across three commons [+12] in both LTR and TTB", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"]) {
      const { f, svg, r1Uid } = await runFixture({
        name: `six-3-${flow}`,
        rows: sixAlternatingCommonRows(),
        extraWires: { 111111: 12, 333333: 12, 555555: 12 },
        flow,
      });
      const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
      expect(m.crossings, flow).toHaveLength(0);
      expect(m.dq13Attach.findings, flow).toHaveLength(0);
      for (const r of m.native.rayReports) {
        expect(r.foreignContacts, `${flow} ${r.att}`).toBe(0);
        expect(r.unauthorizedGaps, `${flow} ${r.att}`).toBe(0);
      }
      const raster = await checkProvenanceRasterSeparation(
        page,
        svg,
        f.ir,
        r1Uid,
      );
      expect(raster.adjacentDistinctNetPixels, flow).toBe(0);
    }
  });

  it("renders mixed same-net and distinct-net six-row commons cleanly in LTR and TTB", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"]) {
      const { f, svg, r1Uid } = await runFixture({
        name: `mixed-net-${flow}`,
        rows: sixAlternatingCommonRows(),
        extraWires: { 111111: 12, 333333: 12, 555555: 12 },
        jumpers: [["111111", "333333"]],
        flow,
      });
      const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
      expect(m.crossings, flow).toHaveLength(0);
      expect(m.dq13Attach.findings, flow).toHaveLength(0);
      for (const r of m.native.rayReports) {
        expect(r.foreignContacts, `${flow} ${r.att}`).toBe(0);
        expect(r.unauthorizedGaps, `${flow} ${r.att}`).toBe(0);
      }
      const raster = await checkProvenanceRasterSeparation(
        page,
        svg,
        f.ir,
        r1Uid,
      );
      expect(raster.adjacentDistinctNetPixels, flow).toBe(0);
    }
  });
});
