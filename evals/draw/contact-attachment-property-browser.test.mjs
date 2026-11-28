import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../../packages/render/dist/sheets.js";
import { compileRelayFixture } from "../../packages/render/test/circuit-attachment-fixtures.ts";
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

function buildRows(commons, crossSide) {
  const rows = [];
  let target = 20;
  let idx = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 1; c <= commons; c++) {
      const common = String(c);
      const other = String(target++);
      const reverse = crossSide && pass > 0;
      rows.push({
        key: `k${idx++}`,
        state: idx % 2 === 0 ? "open" : "closed",
        terminals: reverse ? [other, common] : [common, other],
      });
    }
  }
  return rows;
}

const PAINTED_MATRIX = [
  {
    id: "p-1c-ltr-letter-std-coil",
    commons: 1,
    flow: "left-to-right",
    size: "letter",
    orientation: "portrait",
    layout: "standard",
    crossSide: false,
    tieSameNet: false,
    sharedCoil: true,
  },
  {
    id: "p-2c-ttb-a4-cmp-net-coil",
    commons: 2,
    flow: "top-to-bottom",
    size: "a4",
    orientation: "landscape",
    layout: "compact",
    crossSide: false,
    tieSameNet: true,
    sharedCoil: true,
  },
  {
    id: "p-3c-ltr-a4-cmp-x",
    commons: 3,
    flow: "left-to-right",
    size: "a4",
    orientation: "landscape",
    layout: "compact",
    crossSide: true,
    tieSameNet: false,
    sharedCoil: false,
  },
  {
    id: "p-3c-ttb-letter-std-net",
    commons: 3,
    flow: "top-to-bottom",
    size: "letter",
    orientation: "landscape",
    layout: "standard",
    crossSide: true,
    tieSameNet: true,
    sharedCoil: false,
  },
  {
    id: "p-4c-ltr-tabloid-std-coil",
    commons: 4,
    flow: "left-to-right",
    size: "tabloid",
    orientation: "landscape",
    layout: "standard",
    crossSide: true,
    tieSameNet: true,
    sharedCoil: true,
  },
  {
    id: "p-4c-ttb-a3-cmp-x-coil",
    commons: 4,
    flow: "top-to-bottom",
    size: "a3",
    orientation: "landscape",
    layout: "compact",
    crossSide: true,
    tieSameNet: false,
    sharedCoil: true,
  },
  {
    id: "p-6c-ttb-tabloid-std-x",
    commons: 6,
    flow: "top-to-bottom",
    size: "tabloid",
    orientation: "landscape",
    layout: "standard",
    crossSide: true,
    tieSameNet: true,
    sharedCoil: false,
  },
  {
    id: "p-8c-ttb-a3-cmp-x",
    commons: 8,
    flow: "top-to-bottom",
    size: "a3",
    orientation: "landscape",
    layout: "compact",
    crossSide: true,
    tieSameNet: false,
    sharedCoil: false,
  },
];

describe("contact-attachment property matrix (Chromium painted continuity & clearance)", () => {
  for (const tc of PAINTED_MATRIX) {
    it(`verifies painted continuity and >=0.30 mm clearance on ${tc.id}`, async () => {
      const rows = buildRows(tc.commons, tc.crossSide);
      const f = await compileRelayFixture({
        name: tc.id,
        rows,
        jumpers: tc.tieSameNet ? [["1", "2"]] : [],
        includeCoil: tc.sharedCoil,
        ...(tc.sharedCoil ? { coilTerminals: ["1", "A2"] } : {}),
        flow: tc.flow,
        layout: tc.layout,
        page: { size: tc.size, orientation: tc.orientation, marginMm: 10 },
      });
      cleanups.push(f.cleanup);
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${tc.id}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) return;
      const r1 = f.ir.devices.find((d) => d.designation === "R1");
      const svg = res.value.sheets[0].svg;
      const expectedLeads = rows.length * 2 + (tc.sharedCoil ? 2 : 0);
      const m = await measurePaintedAttachments(page, svg, f.ir, r1.uid);
      const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1.uid);
      expect(m.native.error, tc.id).toBeUndefined();
      expect(m.native.measuredLeads, tc.id).toBe(expectedLeads);
      expect(m.native.measuredLeads, tc.id).toBe(m.native.emittedAttachments);
      expect(m.native.markViolations, tc.id).toBe(0);
      expect(m.crossings, tc.id).toHaveLength(0);
      expect(m.dq13Attach.findings, tc.id).toHaveLength(0);
      for (const rep of m.native.rayReports) {
        expect(rep.foreignContacts, `${tc.id} ${rep.att}`).toBe(0);
        expect(rep.foreignOriginContacts, `${tc.id} ${rep.att}`).toBe(0);
        expect(rep.unauthorizedGaps, `${tc.id} ${rep.att}`).toBe(0);
        if (rep.minWhiteMarginMm !== null)
          expect(
            rep.minWhiteMarginMm,
            `${tc.id} ${rep.att}`,
          ).toBeGreaterThanOrEqual(0.3);
      }
      expect(r.measuredLeads, tc.id).toBe(expectedLeads);
      expect(r.adjacentDistinctOriginPixels, tc.id).toBe(0);
      expect(r.adjacentDistinctNetPixels, tc.id).toBe(0);
    }, 30_000);
  }
});
