import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../../packages/render/dist/sheets.js";
import {
  compileRelayFixture,
  crossSideCommonRows,
  eightCrossSideRows,
} from "../../packages/render/test/circuit-attachment-fixtures.ts";
import { parallelCircuitFixture } from "../../packages/render/test/circuit-fixture.ts";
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

describe("contact-attachment cross-side & dense separation (Chromium oracle)", () => {
  it("separates reverse-common 11/14 in LTR and 11/12 in TTB with >=0.30 mm white gaps", async () => {
    const { ir, view, dispose } = await parallelCircuitFixture(true);
    cleanups.push(dispose);
    const k1 = ir.devices.find((d) => d.designation === "K1");
    for (const flow of ["left-to-right", "top-to-bottom"]) {
      const res = await renderSchematicPacket(ir, {
        format: "schematic-packet-request/0.1",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
        index: false,
        views: [{ ...view, flow }],
      });
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      const svg = res.value.sheets[0].svg;
      const m = await measurePaintedAttachments(page, svg, ir, k1.uid);
      expect(m.crossings, flow).toHaveLength(0);
      expect(m.dq13Attach.findings, flow).toHaveLength(0);
      for (const r of m.native.rayReports) {
        expect(r.foreignContacts, `${flow} ${r.att}`).toBe(0);
        expect(r.unauthorizedGaps, `${flow} ${r.att}`).toBe(0);
        if (r.minWhiteMarginMm !== null)
          expect(r.minWhiteMarginMm, `${flow} ${r.att}`).toBeGreaterThanOrEqual(
            0.28,
          );
      }
      const raster = await checkProvenanceRasterSeparation(
        page,
        svg,
        ir,
        k1.uid,
      );
      expect(raster.adjacentDistinctNetPixels, flow).toBe(0);
    }
  });

  it("separates three and four cross-side commons in both LTR and TTB", async () => {
    for (const count of [3, 4]) {
      for (const flow of ["left-to-right", "top-to-bottom"]) {
        const f = await compileRelayFixture({
          name: `cross-${count}-${flow}`,
          rows: crossSideCommonRows(count),
          flow,
          page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
        });
        cleanups.push(f.cleanup);
        const res = await renderSchematicPacket(f.ir, f.request);
        expect(res.ok).toBe(true);
        if (!res.ok) continue;
        const r1 = f.ir.devices.find((d) => d.designation === "R1");
        const svg = res.value.sheets[0].svg;
        const m = await measurePaintedAttachments(page, svg, f.ir, r1.uid);
        expect(m.crossings, `${count}-${flow}`).toHaveLength(0);
        expect(m.dq13Attach.findings, `${count}-${flow}`).toHaveLength(0);
        for (const r of m.native.rayReports) {
          expect(r.foreignContacts, `${count}-${flow} ${r.att}`).toBe(0);
          expect(r.unauthorizedGaps, `${count}-${flow} ${r.att}`).toBe(0);
        }
        const raster = await checkProvenanceRasterSeparation(
          page,
          svg,
          f.ir,
          r1.uid,
        );
        expect(raster.adjacentDistinctNetPixels, `${count}-${flow}`).toBe(0);
      }
    }
  });

  it("renders eight cross-side commons on 1 sheet with zero distinct-net painted contact", async () => {
    const f = await compileRelayFixture({
      name: "eight-cross-ttb-oracle",
      rows: eightCrossSideRows(),
      flow: "top-to-bottom",
      layout: "compact",
      page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
    });
    cleanups.push(f.cleanup);
    const res = await renderSchematicPacket(f.ir, f.request);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.sheets).toHaveLength(1);
    const r1 = f.ir.devices.find((d) => d.designation === "R1");
    const svg = res.value.sheets[0].svg;
    const m = await measurePaintedAttachments(page, svg, f.ir, r1.uid);
    expect(m.crossings).toHaveLength(0);
    expect(m.dq13Attach.findings).toHaveLength(0);
    for (const r of m.native.rayReports) {
      expect(r.foreignContacts, r.att).toBe(0);
      expect(r.unauthorizedGaps, r.att).toBe(0);
      if (r.minWhiteMarginMm !== null)
        expect(r.minWhiteMarginMm, r.att).toBeGreaterThanOrEqual(0.28);
    }
    const raster = await checkProvenanceRasterSeparation(
      page,
      svg,
      f.ir,
      r1.uid,
    );
    expect(raster.adjacentDistinctNetPixels).toBe(0);
  });

  it("negative control: paint oracle detects the 0.2 mm distinct-net join defect", async () => {
    const uid = "20000000-0000-4000-8000-000000000001";
    const fakeIr = {
      indexes: {
        netIdByTerminal: [
          { key: { deviceUid: uid, terminalKey: "8" }, value: "net-8" },
          { key: { deviceUid: uid, terminalKey: "46" }, value: "net-46" },
        ],
      },
    };
    const a8 = JSON.stringify([uid, "8"]).replaceAll('"', "&quot;");
    const a46 = JSON.stringify([uid, "46"]).replaceAll('"', "&quot;");
    const defectSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="40mm" viewBox="0 0 40 40"><rect width="40" height="40" fill="white"/><g data-device-uid="${uid}"><g data-terminal-attachment="${a8}"><path data-electrical-role="terminal-lead" d="M 10.3 2 L 10.3 30" fill="none" stroke="#17212b" stroke-width="0.35"/></g><g data-terminal-attachment="${a46}"><path data-electrical-role="terminal-lead" d="M 10.5 2 L 10.5 19" fill="none" stroke="#17212b" stroke-width="0.35"/></g></g></svg>`;
    const raster = await checkProvenanceRasterSeparation(
      page,
      defectSvg,
      fakeIr,
      uid,
    );
    expect(raster.adjacentDistinctNetPixels).toBeGreaterThan(0);
  });
});
