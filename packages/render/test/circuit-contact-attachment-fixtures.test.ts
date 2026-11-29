import { afterAll, describe, expect, it } from "vitest";
import { renderSchematicPacket } from "../src/sheets.js";
import { prepareCircuitView } from "../src/circuit.js";
import { CircuitRenderError } from "../src/render-error-context.js";
import {
  compileRelayFixture,
  crossSideCommonRows,
  eightCrossSideRows,
  sixAlternatingCommonRows,
  type CompiledRelayFixture,
} from "./circuit-attachment-fixtures.js";
import { parallelCircuitFixture } from "./circuit-fixture.js";

const cleanups: (() => Promise<void>)[] = [];

afterAll(async () => {
  await Promise.all(cleanups.map((fn) => fn()));
});

async function compileTracked(
  options: Parameters<typeof compileRelayFixture>[0],
): Promise<CompiledRelayFixture> {
  const fixture = await compileRelayFixture(options);
  cleanups.push(fixture.cleanup);
  return fixture;
}

function netIdOf(fixture: CompiledRelayFixture, terminalKey: string): string {
  const r1 = fixture.ir.devices.find((d) => d.designation === "R1");
  if (!r1) throw new Error("Missing R1 device");
  const entry = fixture.ir.indexes.netIdByTerminal.find(
    (e) => e.key.deviceUid === r1.uid && e.key.terminalKey === terminalKey,
  );
  return entry?.value ?? `unattached:${terminalKey}`;
}

function attachmentPaths(svg: string): string[] {
  return [
    ...svg.matchAll(/data-electrical-role="terminal-lead" d="([^"]+)"/g),
  ].map((m) => m[1] ?? "");
}

describe("contact-attachment acceptance fixtures", () => {
  it("renders alternating two-common [+12] compact letter TTB safely and deterministically", async () => {
    const f = await compileTracked({
      name: "alternating-2-ttb",
      rows: [
        { key: "c1", state: "closed", terminals: ["111111", "12"] },
        { key: "c2", state: "open", terminals: ["333333", "14"] },
        { key: "c3", state: "closed", terminals: ["111111", "16"] },
        { key: "c4", state: "open", terminals: ["333333", "18"] },
      ],
      extraWires: { "111111": 12, "333333": 12 },
      flow: "top-to-bottom",
    });
    expect(netIdOf(f, "111111")).not.toBe(netIdOf(f, "333333"));
    const a = await renderSchematicPacket(f.ir, f.request);
    const b = await renderSchematicPacket(f.ir, f.request);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.sheets).toHaveLength(1);
    expect(a.value.sheets[0]?.svg).toBe(b.value.sheets[0]?.svg);
    expect(
      attachmentPaths(a.value.sheets[0]?.svg ?? "").length,
    ).toBeGreaterThanOrEqual(8);
  });

  it("renders four contacts sharing 111111 [+12] compact letter TTB without full-route halos", async () => {
    const f = await compileTracked({
      name: "four-contact-111111-ttb",
      rows: [
        { key: "c1", state: "closed", terminals: ["111111", "12"] },
        { key: "c2", state: "open", terminals: ["111111", "14"] },
        { key: "c3", state: "closed", terminals: ["111111", "16"] },
        { key: "c4", state: "open", terminals: ["111111", "18"] },
      ],
      extraWires: { "111111": 12 },
      flow: "top-to-bottom",
    });
    const res = await renderSchematicPacket(f.ir, f.request);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.sheets).toHaveLength(1);
    const svg = res.value.sheets[0]?.svg ?? "";
    expect(svg).not.toContain('stroke="white" stroke-width=".8"');
  });

  it("renders six alternating rows across three commons [+12] in both LTR and TTB", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `six-3-${flow}`,
        rows: sixAlternatingCommonRows(),
        extraWires: { "111111": 12, "333333": 12, "555555": 12 },
        flow,
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value.sheets).toHaveLength(1);
    }
  });

  it("renders mixed same-net and distinct-net six-row commons in LTR and TTB", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `mixed-net-${flow}`,
        rows: sixAlternatingCommonRows(),
        extraWires: { "111111": 12, "333333": 12, "555555": 12 },
        jumpers: [["111111", "333333"]],
        flow,
      });
      expect(netIdOf(f, "111111")).toBe(netIdOf(f, "333333"));
      expect(netIdOf(f, "111111")).not.toBe(netIdOf(f, "555555"));
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value.sheets).toHaveLength(1);
    }
  });

  it("renders four commons on NORTH and mirrored SOUTH faces compact letter TTB", async () => {
    const northRows = [
      { key: "c1", state: "open" as const, terminals: ["11", "12"] as const },
      { key: "c2", state: "closed" as const, terminals: ["21", "22"] as const },
      { key: "c3", state: "open" as const, terminals: ["31", "32"] as const },
      { key: "c4", state: "closed" as const, terminals: ["41", "42"] as const },
      { key: "c5", state: "open" as const, terminals: ["11", "14"] as const },
      { key: "c6", state: "closed" as const, terminals: ["21", "24"] as const },
      { key: "c7", state: "open" as const, terminals: ["31", "34"] as const },
      { key: "c8", state: "closed" as const, terminals: ["41", "44"] as const },
    ];
    const southRows = northRows.map((r) => ({
      ...r,
      terminals: [r.terminals[1], r.terminals[0]] as const,
    }));
    for (const [name, rows] of [
      ["four-north-ttb", northRows],
      ["four-south-ttb", southRows],
    ] as const) {
      const f = await compileTracked({ name, rows, flow: "top-to-bottom" });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value.sheets).toHaveLength(1);
    }
  });

  it("renders three and four cross-side commons in LTR and TTB", async () => {
    for (const count of [3, 4]) {
      for (const flow of ["left-to-right", "top-to-bottom"] as const) {
        const f = await compileTracked({
          name: `cross-${count}-${flow}`,
          rows: crossSideCommonRows(count),
          flow,
          page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
        });
        const res = await renderSchematicPacket(f.ir, f.request);
        expect(res.ok).toBe(true);
        if (res.ok) expect(res.value.sheets).toHaveLength(1);
      }
    }
  });

  it("renders eight cross-side commons (16 NO rows) on ONE sheet in compact TTB tabloid", async () => {
    const f = await compileTracked({
      name: "eight-cross-side-ttb",
      rows: eightCrossSideRows(),
      flow: "top-to-bottom",
      layout: "compact",
      page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
    });
    expect(netIdOf(f, "8")).not.toBe(netIdOf(f, "46"));
    const res = await renderSchematicPacket(f.ir, f.request);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.sheets).toHaveLength(1);
    expect(attachmentPaths(res.value.sheets[0]?.svg ?? "")).toHaveLength(32);
  });

  it("renders parallelCircuitFixture(false) and (true) in both LTR and TTB", async () => {
    for (const reverse of [false, true]) {
      const { ir, view, dispose } = await parallelCircuitFixture(reverse);
      cleanups.push(dispose);
      for (const flow of ["left-to-right", "top-to-bottom"] as const) {
        const res = await renderSchematicPacket(ir, {
          format: "schematic-packet-request/0.1",
          page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
          index: false,
          views: [{ ...view, flow }],
        });
        expect(res.ok).toBe(true);
        if (res.ok) expect(res.value.sheets).toHaveLength(1);
      }
    }
  });

  it("fails closed with contextual R006 attachmentCapacity when 16 dense cross-side commons overflow", async () => {
    const rows = [];
    for (let i = 1; i <= 16; i++)
      rows.push({
        key: `a${i}`,
        state: "open" as const,
        terminals: [`${i}`, `${50 + i}`] as const,
      });
    for (let i = 1; i <= 16; i++)
      rows.push({
        key: `b${i}`,
        state: "open" as const,
        terminals: [`${100 + i}`, `${i}`] as const,
      });
    const f = await compileTracked({
      name: "overflow-16-cross",
      rows,
      flow: "top-to-bottom",
      page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
    });
    let caught: unknown;
    try {
      await prepareCircuitView(f.ir, {
        format: "circuit-view-request/0.1",
        title: "overflow",
        flow: "top-to-bottom",
        groups: [
          {
            id: "overflow",
            functions: rows.map((r) => ({
              device: { by: "designation", value: "R1" },
              key: r.key,
            })),
            conductors: [],
          },
        ],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CircuitRenderError);
    if (caught instanceof CircuitRenderError) {
      expect(caught.error.code).toBe("R006");
      expect(caught.error.reason).toBe("unprintable-layout");
      expect(caught.error.details?.attachmentCapacity).toBeDefined();
    }
  });

  it("plans shared-origin relay NC(A1,14) + NO(A1,12) + coil(A1,A2) without legacy white halos in compact LTR and TTB tabloid", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `shared-a1-3fn-${flow}`,
        rows: [
          { key: "nc", state: "closed", terminals: ["A1", "14"] },
          { key: "no", state: "open", terminals: ["A1", "12"] },
        ],
        includeCoil: true,
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${flow}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      expect(res.value.sheets).toHaveLength(1);
      const svg = res.value.sheets[0]?.svg ?? "";
      expect(attachmentPaths(svg), flow).toHaveLength(6);
      expect(svg, flow).not.toContain('stroke="white" stroke-width=".8"');
    }
  });

  it("plans shared-origin contact(14,A1) + coil(A1,A2) without legacy white halos in compact LTR and TTB tabloid", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `shared-a1-2fn-${flow}`,
        rows: [{ key: "c1", state: "open", terminals: ["14", "A1"] }],
        includeCoil: true,
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${flow}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      expect(res.value.sheets).toHaveLength(1);
      const svg = res.value.sheets[0]?.svg ?? "";
      expect(attachmentPaths(svg), flow).toHaveLength(4);
      expect(svg, flow).not.toContain('stroke="white" stroke-width=".8"');
    }
  });

  it("renders contact(A1,14) + generic input channel(A1) in compact LTR and TTB tabloid (#672)", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `shared-a1-input-channel-${flow}`,
        symbol: "thermite:io-module",
        rows: [{ key: "c1", state: "open", terminals: ["A1", "14"] }],
        extraFunctions: [
          {
            key: "ch1",
            kind: "channel",
            direction: "input",
            terminals: ["A1"],
          },
        ],
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${flow}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      expect(res.value.sheets).toHaveLength(1);
      expect(
        attachmentPaths(res.value.sheets[0]?.svg ?? ""),
        flow,
      ).toHaveLength(2);
    }
  });

  it("renders contact(A1,14) + generic interface(A1,X2) in compact LTR and TTB tabloid (#672)", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `shared-a1-interface-${flow}`,
        symbol: "thermite:io-module",
        rows: [{ key: "c1", state: "open", terminals: ["A1", "14"] }],
        extraFunctions: [
          { key: "iface", kind: "other", terminals: ["A1", "X2"] },
        ],
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${flow}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      expect(res.value.sheets).toHaveLength(1);
      expect(
        attachmentPaths(res.value.sheets[0]?.svg ?? ""),
        flow,
      ).toHaveLength(2);
    }
  });

  it("renders contact(A1,14) + source(A1) in compact LTR and TTB tabloid (#672)", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `shared-a1-source-${flow}`,
        symbol: "thermite:io-module",
        rows: [{ key: "c1", state: "open", terminals: ["A1", "14"] }],
        extraFunctions: [{ key: "src", kind: "source", terminals: ["A1"] }],
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${flow}: ${res.ok ? "" : res.error.message}`).toBe(true);
      if (!res.ok) continue;
      expect(res.value.sheets).toHaveLength(1);
      expect(
        attachmentPaths(res.value.sheets[0]?.svg ?? ""),
        flow,
      ).toHaveLength(2);
    }
  });

  it("still refuses contact(A1,14) + motor(A1,U2) overlap with R006 in compact LTR and TTB tabloid (#672)", async () => {
    for (const flow of ["left-to-right", "top-to-bottom"] as const) {
      const f = await compileTracked({
        name: `shared-a1-motor-${flow}`,
        symbol: "thermite:io-module",
        circuitSymbols: { mtr: "motor" },
        rows: [{ key: "c1", state: "open", terminals: ["A1", "14"] }],
        extraFunctions: [{ key: "mtr", kind: "load", terminals: ["A1", "U2"] }],
        flow,
        layout: "compact",
        page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
      });
      const res = await renderSchematicPacket(f.ir, f.request);
      expect(res.ok, `${flow}: motor overlap must refuse`).toBe(false);
      if (!res.ok) {
        expect(res.error.code, flow).toBe("R006");
        expect(res.error.reason, flow).toBe("unprintable-layout");
        expect(res.error.details?.attachmentCapacity, flow).toBeDefined();
      }
    }
  });

  it("handles every source circuitSymbols variant (source, dc-output, winding) safely in both flows (#672)", async () => {
    const variants: readonly {
      readonly mark: "source" | "dc-output" | "winding";
      readonly expectOk: boolean;
    }[] = [
      { mark: "source", expectOk: true },
      { mark: "dc-output", expectOk: false },
      { mark: "winding", expectOk: false },
    ];
    for (const { mark, expectOk } of variants) {
      for (const flow of ["left-to-right", "top-to-bottom"] as const) {
        const f = await compileTracked({
          name: `shared-a1-src-${mark}-${flow}`,
          symbol: "thermite:io-module",
          circuitSymbols: { src: mark },
          rows: [{ key: "c", state: "open", terminals: ["A1", "14"] }],
          extraFunctions: [
            { key: "src", kind: "source", terminals: ["A1", "X2"] },
          ],
          flow,
          layout: "compact",
          page: { size: "tabloid", orientation: "landscape", marginMm: 10 },
        });
        const res = await renderSchematicPacket(f.ir, f.request);
        expect(res.ok, `${mark}/${flow}`).toBe(expectOk);
        if (expectOk && res.ok) {
          expect(res.value.sheets).toHaveLength(1);
          expect(
            attachmentPaths(res.value.sheets[0]?.svg ?? ""),
            `${mark}/${flow}`,
          ).toHaveLength(2);
        } else if (!res.ok) {
          expect(res.error.code, `${mark}/${flow}`).toBe("R006");
          expect(res.error.reason, `${mark}/${flow}`).toBe(
            "unprintable-layout",
          );
          expect(
            res.error.details?.attachmentCapacity,
            `${mark}/${flow}`,
          ).toBeDefined();
        }
      }
    }
  });
});
