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

function assertOraclePass(m, raster, expectedLeads, label) {
  expect(m.native.error, label).toBeUndefined();
  expect(m.native.ownerCount, label).toBeGreaterThan(0);
  expect(m.native.measuredLeads, label).toBeGreaterThan(0);
  expect(m.native.measuredLeads, label).toBe(m.native.emittedAttachments);
  expect(m.native.measuredLeads, label).toBe(m.native.svgDeviceAttachments);
  expect(m.native.unmeasuredLeads ?? 0, label).toBe(0);
  if (expectedLeads !== undefined)
    expect(m.native.measuredLeads, label).toBe(expectedLeads);
  expect(m.native.marksSampled, label).toBeGreaterThan(0);
  expect(m.native.markViolations, label).toBe(0);
  expect(m.crossings, label).toHaveLength(0);
  expect(m.dq13Attach.findings, label).toHaveLength(0);
  for (const r of m.native.rayReports) {
    expect(r.foreignContacts, `${label} ${r.att}`).toBe(0);
    expect(r.foreignOriginContacts, `${label} ${r.att}`).toBe(0);
    expect(r.unauthorizedGaps, `${label} ${r.att}`).toBe(0);
    expect(r.maxUnauthorizedGapMm, `${label} ${r.att}`).toBeLessThan(0.1);
    if (r.minWhiteMarginMm !== null)
      expect(r.minWhiteMarginMm, `${label} ${r.att}`).toBeGreaterThanOrEqual(
        0.3,
      );
  }
  if (raster) {
    expect(raster.error, label).toBeUndefined();
    expect(raster.measuredLeads, label).toBeGreaterThan(0);
    expect(raster.measuredLeads, label).toBe(raster.emittedAttachments);
    if (expectedLeads !== undefined)
      expect(raster.measuredLeads, label).toBe(expectedLeads);
    expect(raster.distinctOrigins, label).toBeGreaterThan(0);
    expect(raster.adjacentDistinctOriginPixels, label).toBe(0);
    expect(raster.adjacentDistinctNetPixels, label).toBe(0);
    expect(raster.missingOriginColors, label).toBe(0);
    expect(raster.unpaintedLeads, label).toBe(0);
  }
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
    const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
    assertOraclePass(m, r, 6, "dol-r1-equiv");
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
    const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
    assertOraclePass(m, r, 8, "four-contact-111111");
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
    const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
    assertOraclePass(m, r, 8, "alternating-2-ttb");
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
      const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
      assertOraclePass(m, r, 12, `six-3-${flow}`);
    }
  });

  it("measures all 12 leads on mixed same-net/distinct-net six-row commons despite junction circles", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"]) {
      const { f, svg, r1Uid } = await runFixture({
        name: `mixed-net-${flow}`,
        rows: sixAlternatingCommonRows(),
        extraWires: { 111111: 12, 333333: 12, 555555: 12 },
        jumpers: [["111111", "333333"]],
        flow,
      });
      const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
      const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
      assertOraclePass(m, r, 12, `mixed-net-${flow}`);
      // 9 distinct physical origins (111111, 333333, 555555 + 6 targets), even though 111111 & 333333 share a net.
      expect(r.distinctOrigins, flow).toBe(9);
      expect(r.distinctNets, flow).toBeLessThan(r.distinctOrigins);
    }
  });

  it("paints continuous branches on shared-origin relay NC(A1,14) + NO(A1,12) + coil(A1,A2) in compact LTR and TTB tabloid", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"]) {
      const { f, svg, r1Uid } = await runFixture({
        name: `shared-a1-3fn-oracle-${flow}`,
        rows: [
          { key: "nc", state: "closed", terminals: ["A1", "14"] },
          { key: "no", state: "open", terminals: ["A1", "12"] },
        ],
        includeCoil: true,
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
      const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
      assertOraclePass(m, r, 6, `shared-a1-3fn-${flow}`);
    }
  });

  it("paints continuous branches without A2 label crossing on contact(14,A1) + coil(A1,A2) in compact LTR and TTB tabloid", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"]) {
      const { f, svg, r1Uid } = await runFixture({
        name: `shared-a1-2fn-oracle-${flow}`,
        rows: [{ key: "c1", state: "open", terminals: ["14", "A1"] }],
        includeCoil: true,
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
      const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
      assertOraclePass(m, r, 4, `shared-a1-2fn-${flow}`);
    }
  });

  it("paints continuous contact leads on shared-origin contact + input channel, interface (A1,X2), and source in compact LTR and TTB tabloid (#672)", async () => {
    const scenarios = [
      {
        tag: "input-channel",
        extraFunctions: [
          {
            key: "ch1",
            kind: "channel",
            direction: "input",
            terminals: ["A1"],
          },
        ],
      },
      {
        tag: "interface",
        extraFunctions: [
          { key: "iface", kind: "other", terminals: ["A1", "X2"] },
        ],
      },
      {
        tag: "source",
        extraFunctions: [{ key: "src", kind: "source", terminals: ["A1"] }],
      },
      {
        tag: "source-2term",
        circuitSymbols: { src: "source" },
        extraFunctions: [
          { key: "src", kind: "source", terminals: ["A1", "X2"] },
        ],
      },
    ];
    for (const sc of scenarios) {
      for (const flow of ["left-to-right", "top-to-bottom"]) {
        const { f, svg, r1Uid } = await runFixture({
          name: `shared-a1-${sc.tag}-oracle-${flow}`,
          symbol: "thermite:io-module",
          ...(sc.circuitSymbols ? { circuitSymbols: sc.circuitSymbols } : {}),
          rows: [{ key: "c1", state: "open", terminals: ["A1", "14"] }],
          extraFunctions: sc.extraFunctions,
          flow,
          layout: "compact",
          page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
        });
        const m = await measurePaintedAttachments(page, svg, f.ir, r1Uid);
        const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1Uid);
        assertOraclePass(m, r, 2, `shared-a1-${sc.tag}-${flow}`);
      }
    }
  });
});
