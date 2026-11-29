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

function assertCrossingOraclePass(m, raster, expectedLeads, label) {
  expect(m.native.error, label).toBeUndefined();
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
    if (r.minWhiteMarginMm !== null)
      expect(r.minWhiteMarginMm, `${label} ${r.att}`).toBeGreaterThanOrEqual(
        0.3,
      );
  }
  expect(raster.error, label).toBeUndefined();
  expect(raster.measuredLeads, label).toBe(m.native.measuredLeads);
  expect(raster.adjacentDistinctOriginPixels, label).toBe(0);
  expect(raster.adjacentDistinctNetPixels, label).toBe(0);
  expect(raster.missingOriginColors, label).toBe(0);
  expect(raster.unpaintedLeads, label).toBe(0);
}

function buildPartialOcclusionMutations(baseSvg) {
  const lead14Re =
    /(<g data-terminal-attachment="\[&quot;[^&]+&quot;,&quot;14&quot;\]"[^>]*>)(<path data-electrical-role="terminal-lead" d="M 0 5\.5 L 9 5\.5"[^>]*\/>)/;
  expect(lead14Re.test(baseSvg)).toBe(true);
  const clipDefs =
    '<defs><clipPath id="partial-cut-030"><rect x="-10" y="-10" width="14.35" height="30"/><rect x="4.65" y="-10" width="20" height="30"/></clipPath></defs>';
  const maskDefs =
    '<defs><mask id="partial-mask-030"><rect x="-10" y="-10" width="50" height="30" fill="white"/><rect x="4.35" y="-10" width="0.30" height="30" fill="black"/></mask></defs>';
  return [
    {
      name: "partial-clip-030mm",
      svg: baseSvg
        .replace("</svg>", `${clipDefs}</svg>`)
        .replace(
          lead14Re,
          (_, g, p) =>
            `${g}${p.replace("<path ", '<path clip-path="url(#partial-cut-030)" ')}`,
        ),
      expectUnmeasured: true,
    },
    {
      name: "partial-mask-030mm",
      svg: baseSvg
        .replace("</svg>", `${maskDefs}</svg>`)
        .replace(
          lead14Re,
          (_, g, p) =>
            `${g}${p.replace("<path ", '<path mask="url(#partial-mask-030)" ')}`,
        ),
      expectUnmeasured: true,
    },
    {
      name: "partial-white-rect-030mm",
      svg: baseSvg.replace(
        lead14Re,
        (_, g, p) =>
          `${g}${p}<rect x="4.35" y="4.5" width="0.30" height="2" fill="white" stroke="none"/>`,
      ),
      expectUnmeasured: false,
    },
  ];
}

function buildVisibilityMutations(baseSvg) {
  const firstLeadRe =
    /(<path data-electrical-role="terminal-lead"[^>]*)(stroke="#17212b")/;
  expect(firstLeadRe.test(baseSvg)).toBe(true);
  let seen = 0;
  const oneBranchHidden = baseSvg.replace(
    /<path data-electrical-role="terminal-lead"/g,
    (match) => (++seen === 3 ? `${match} visibility="hidden"` : match),
  );
  expect(seen).toBe(4);
  return [
    {
      name: "visibility-hidden",
      svg: baseSvg.replace(firstLeadRe, '$1visibility="hidden" $2'),
      expectMissingColor: true,
    },
    {
      name: "display-none",
      svg: baseSvg.replace(firstLeadRe, '$1display="none" $2'),
      expectMissingColor: true,
    },
    {
      name: "opacity-0",
      svg: baseSvg.replace(firstLeadRe, '$1opacity="0" $2'),
      expectMissingColor: true,
    },
    {
      name: "stroke-opacity-0",
      svg: baseSvg.replace(firstLeadRe, '$1stroke-opacity="0" $2'),
      expectMissingColor: true,
    },
    {
      name: "stroke-none",
      svg: baseSvg.replace(firstLeadRe, '$1stroke="none"'),
      expectMissingColor: true,
    },
    {
      name: "white-rect-cover",
      svg: baseSvg.replace(
        "</svg>",
        '<rect x="0" y="0" width="1000" height="1000" fill="white" stroke="none"/></svg>',
      ),
      expectMissingColor: true,
    },
    {
      name: "shared-origin-one-branch-hidden",
      svg: oneBranchHidden,
      expectMissingColor: false,
    },
  ];
}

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
      const r = await checkProvenanceRasterSeparation(page, svg, ir, k1.uid);
      assertCrossingOraclePass(m, r, undefined, `reverse-${flow}`);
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
        const r = await checkProvenanceRasterSeparation(
          page,
          svg,
          f.ir,
          r1.uid,
        );
        assertCrossingOraclePass(m, r, count * 4, `cross-${count}-${flow}`);
      }
    }
  });

  it("renders eight cross-side commons on 1 sheet with >=0.30 mm separation and zero painted contact", async () => {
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
    const r = await checkProvenanceRasterSeparation(page, svg, f.ir, r1.uid);
    assertCrossingOraclePass(m, r, 32, "eight-cross-ttb");
  });

  it("negative controls: detects 0.2 mm distinct-origin join on same net and ignores preceding junction circles", async () => {
    const uid = "20000000-0000-4000-8000-000000000001";
    const fakeIr = {
      indexes: {
        netIdByTerminal: [
          { key: { deviceUid: uid, terminalKey: "8" }, value: "shared-net" },
          { key: { deviceUid: uid, terminalKey: "46" }, value: "shared-net" },
        ],
      },
    };
    const a8 = JSON.stringify([uid, "8"]).replaceAll('"', "&quot;");
    const a46 = JSON.stringify([uid, "46"]).replaceAll('"', "&quot;");
    const f8 = JSON.stringify({ x: 10.3, y: 2 }).replaceAll('"', "&quot;");
    const f46 = JSON.stringify({ x: 10.5, y: 2 }).replaceAll('"', "&quot;");
    // Preceding junction circle carries data-device-uid; oracle must skip it and measure the device group.
    const defectSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="40mm" viewBox="0 0 40 40"><rect width="40" height="40" fill="white"/><circle data-circuit-junction="true" data-device-uid="${uid}" cx="5" cy="5" r="0.6" fill="#17212b"/><g data-device-uid="${uid}" data-circuit-functions="[]"><g data-terminal-attachment="${a8}" data-attachment-from="${f8}"><path data-electrical-role="terminal-lead" d="M 10.3 2 L 10.3 30" fill="none" stroke="#17212b" stroke-width="0.35"/></g><g data-terminal-attachment="${a46}" data-attachment-from="${f46}"><path data-electrical-role="terminal-lead" d="M 10.5 2 L 10.5 19" fill="none" stroke="#17212b" stroke-width="0.35"/></g></g></svg>`;
    const raster = await checkProvenanceRasterSeparation(
      page,
      defectSvg,
      fakeIr,
      uid,
    );
    expect(raster.measuredLeads).toBe(2);
    expect(raster.distinctOrigins).toBe(2);
    expect(raster.adjacentDistinctOriginPixels).toBeGreaterThan(0);
    expect(raster.adjacentDistinctNetPixels).toBe(0);
  });

  it("negative controls: fails on hidden, display-none, opacity-0, stroke-opacity-0, stroke-none, white-rect-occluded, and shared-origin hidden-branch leads (#672)", async () => {
    const f = await compileRelayFixture({
      name: "oracle-visibility-controls",
      rows: [{ key: "c1", state: "open", terminals: ["14", "A1"] }],
      includeCoil: true,
      flow: "left-to-right",
      layout: "compact",
      page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
    });
    cleanups.push(f.cleanup);
    const res = await renderSchematicPacket(f.ir, f.request);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r1 = f.ir.devices.find((d) => d.designation === "R1");
    for (const mut of buildVisibilityMutations(res.value.sheets[0].svg)) {
      const m = await measurePaintedAttachments(page, mut.svg, f.ir, r1.uid);
      const r = await checkProvenanceRasterSeparation(
        page,
        mut.svg,
        f.ir,
        r1.uid,
      );
      const totalGaps = m.native.rayReports.reduce(
        (s, x) => s + x.unauthorizedGaps,
        0,
      );
      expect(
        totalGaps + (m.native.invisibleLeads ?? 0),
        `${mut.name}: DOM paint oracle must fail`,
      ).toBeGreaterThan(0);
      expect(
        r.unpaintedLeads,
        `${mut.name}: raster per-lead check must fail`,
      ).toBeGreaterThan(0);
      if (mut.expectMissingColor)
        expect(
          r.missingOriginColors,
          `${mut.name}: raster per-color check must fail`,
        ).toBeGreaterThan(0);
    }
  }, 60_000);

  it("negative controls: fails on 0.30 mm partial clip-path, partial mask, partial white-rect cover, and foreign dark mark overlap (#672)", async () => {
    const f = await compileRelayFixture({
      name: "oracle-partial-occlusion-controls",
      rows: [{ key: "c1", state: "open", terminals: ["14", "A1"] }],
      includeCoil: true,
      flow: "left-to-right",
      layout: "compact",
      page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
    });
    cleanups.push(f.cleanup);
    const res = await renderSchematicPacket(f.ir, f.request);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r1 = f.ir.devices.find((d) => d.designation === "R1");
    for (const mut of buildPartialOcclusionMutations(res.value.sheets[0].svg)) {
      const m = await measurePaintedAttachments(page, mut.svg, f.ir, r1.uid);
      const r = await checkProvenanceRasterSeparation(
        page,
        mut.svg,
        f.ir,
        r1.uid,
      );
      if (mut.expectUnmeasured) {
        expect(
          m.native.unmeasuredLeads,
          `${mut.name}: DOM must fail closed with unmeasured lead`,
        ).toBeGreaterThan(0);
        expect(
          m.native.measuredLeads,
          `${mut.name}: measuredLeads must be < emittedAttachments`,
        ).toBeLessThan(m.native.emittedAttachments);
      } else {
        const gaps = m.native.rayReports.reduce(
          (s, x) => s + x.unauthorizedGaps,
          0,
        );
        expect(
          gaps,
          `${mut.name}: DOM must detect white-rect gap`,
        ).toBeGreaterThan(0);
      }
      expect(
        r.unpaintedLeads,
        `${mut.name}: dense raster check must detect 0.30 mm cut`,
      ).toBeGreaterThan(0);
    }
    const foreignMarkSvg = res.value.sheets[0].svg.replace(
      /(<g data-function-key="c1"[^>]*>)/,
      '$1<g data-circuit-mark="dc-output"><rect data-electrical-role="functional-boundary" x="9.667" y="4" width="6.667" height="10" fill="none" stroke="#17212b" stroke-width="0.35"/></g>',
    );
    const fm = await measurePaintedAttachments(
      page,
      foreignMarkSvg,
      f.ir,
      r1.uid,
    );
    expect(
      fm.native.markViolations,
      "foreign dark mark overlapping contact conductive legs must fail mark audit",
    ).toBeGreaterThan(0);
  }, 60_000);
});
