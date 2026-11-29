import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compileProject,
  lockProject,
  type ElectricalIr,
} from "@thermite/compiler";
import type { SchematicPacketRequest } from "../src/sheets.js";

export interface RelayContactRowSpec {
  readonly key: string;
  readonly state: "open" | "closed";
  readonly terminals: readonly [string, string];
}

export interface ExtraFunctionSpec {
  readonly key: string;
  readonly kind: "channel" | "other" | "source" | "load" | "coil";
  readonly terminals: readonly string[];
  readonly direction?: "input" | "output";
}

export interface RelayFixtureOptions {
  readonly name: string;
  readonly rows: readonly RelayContactRowSpec[];
  readonly extraFunctions?: readonly ExtraFunctionSpec[];
  readonly symbol?: string;
  readonly circuitSymbols?: Readonly<Record<string, string>>;
  readonly extraWires?: Readonly<Record<string, number>>;
  readonly selectedConductors?: readonly string[];
  readonly jumpers?: readonly (readonly [string, string])[];
  readonly includeCoil?: boolean;
  readonly coilTerminals?: readonly [string, string];
  readonly flow: "left-to-right" | "top-to-bottom";
  readonly layout?: "compact" | "standard";
  readonly page?: {
    readonly size: "letter" | "a4" | "tabloid" | "a3";
    readonly orientation: "portrait" | "landscape";
    readonly marginMm: number;
  };
}

export interface CompiledRelayFixture {
  readonly dir: string;
  readonly ir: ElectricalIr;
  readonly request: SchematicPacketRequest;
  readonly cleanup: () => Promise<void>;
}

const uid = (n: number) =>
  `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function buildTypes(options: RelayFixtureOptions) {
  const keys = new Set<string>();
  for (const row of options.rows) {
    keys.add(row.terminals[0]);
    keys.add(row.terminals[1]);
  }
  const coilTerms = options.coilTerminals ?? (["A1", "A2"] as const);
  if (options.includeCoil) {
    keys.add(coilTerms[0]);
    keys.add(coilTerms[1]);
  }
  for (const extra of options.extraFunctions ?? [])
    for (const term of extra.terminals) keys.add(term);
  const terminals = Object.fromEntries(
    [...keys].map((k) => [k, { connection_policy: "shared" }]),
  );
  const functions: Record<string, unknown> = Object.fromEntries(
    options.rows.map((r) => [
      r.key,
      { kind: "contact", normal_state: r.state, terminals: [...r.terminals] },
    ]),
  );
  if (options.includeCoil)
    functions.coil = { kind: "coil", terminals: [...coilTerms] };
  for (const extra of options.extraFunctions ?? [])
    functions[extra.key] = {
      kind: extra.kind,
      terminals: [...extra.terminals],
      ...(extra.direction ? { direction: extra.direction } : {}),
    };
  return {
    types: [
      {
        kind: "device_type",
        id: "synth:relay",
        symbol: options.symbol ?? "thermite:relay",
        ...(options.circuitSymbols
          ? { circuitSymbols: options.circuitSymbols }
          : {}),
        terminals,
        functions,
      },
      {
        kind: "device_type",
        id: "synth:load",
        symbol: "thermite:lamp",
        terminals: {
          X1: { connection_policy: "shared" },
          X2: { connection_policy: "shared" },
        },
        functions: { lamp: { kind: "load", terminals: ["X1", "X2"] } },
      },
    ],
  };
}

function buildSource(options: RelayFixtureOptions) {
  const objects: unknown[] = [
    { kind: "device", uid: uid(1), designation: "R1", type: "synth:relay" },
  ];
  const selectedWireNames: string[] = [];
  let nextUid = 10;
  for (const [terminal, extraCount] of Object.entries(
    options.extraWires ?? {},
  )) {
    for (let i = 0; i < extraCount + 1; i++) {
      const dev = `L_${terminal}_${i}`;
      const wire = `W_${terminal}_${i}`;
      objects.push(
        {
          kind: "device",
          uid: uid(nextUid++),
          designation: dev,
          type: "synth:load",
        },
        {
          kind: "wire",
          uid: uid(nextUid++),
          designation: wire,
          endpoints: [
            { device: "R1", terminal },
            { device: dev, terminal: "X1" },
          ],
          properties: { label: `N_${terminal}` },
        },
      );
      if (i === 0) selectedWireNames.push(wire);
    }
  }
  for (const [ji, [a, b]] of (options.jumpers ?? []).entries()) {
    const name = `J_${ji}`;
    objects.push({
      kind: "jumper",
      uid: uid(nextUid++),
      designation: name,
      endpoints: [
        { device: "R1", terminal: a },
        { device: "R1", terminal: b },
      ],
    });
    selectedWireNames.push(name);
  }
  return { objects, selectedWireNames };
}

/** Compile a deterministic synthetic relay fixture with valid library locks. */
export async function compileRelayFixture(
  options: RelayFixtureOptions,
): Promise<CompiledRelayFixture> {
  const dir = await mkdtemp(join(tmpdir(), "thermite-routing-"));
  const write = (rel: string, data: unknown) =>
    writeFile(join(dir, rel), JSON.stringify(data, null, 2));
  await mkdir(join(dir, "library"), { recursive: true });
  await write("system.json", {
    format: "electrical-system/0.1",
    project: { name: options.name },
    sources: ["source.json"],
    libraries: [{ name: "synth", version: "0.1.0", path: "library" }],
  });
  await write("library/library.json", {
    name: "synth",
    version: "0.1.0",
    sources: ["types.json"],
  });
  await write("library/types.json", buildTypes(options));
  const { objects, selectedWireNames } = buildSource(options);
  await write("source.json", { objects });
  const locked = await lockProject(dir);
  if (!locked.ok)
    throw new Error(`Lock failed: ${JSON.stringify(locked.diagnostics)}`);
  const compiled = await compileProject(dir);
  if (!compiled.ok)
    throw new Error(`Compile failed: ${JSON.stringify(compiled.diagnostics)}`);
  const conductors = options.selectedConductors ?? selectedWireNames;
  const functions = [
    ...options.rows.map((r) => ({
      device: { by: "designation" as const, value: "R1" },
      key: r.key,
    })),
    ...(options.includeCoil
      ? [{ device: { by: "designation" as const, value: "R1" }, key: "coil" }]
      : []),
    ...(options.extraFunctions ?? []).map((e) => ({
      device: { by: "designation" as const, value: "R1" },
      key: e.key,
    })),
  ];
  const request: SchematicPacketRequest = {
    format: "schematic-packet-request/0.1",
    page: options.page ?? {
      size: "letter",
      orientation: "landscape",
      marginMm: 10,
    },
    layout: options.layout ?? "compact",
    index: false,
    views: [
      {
        format: "circuit-view-request/0.1",
        title: options.name,
        flow: options.flow,
        groups: [{ id: options.name, functions, conductors }],
      },
    ],
  };
  return {
    dir,
    ir: compiled.ir,
    request,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export function eightCrossSideRows(): RelayContactRowSpec[] {
  const rows: RelayContactRowSpec[] = [];
  for (let i = 1; i <= 8; i++)
    rows.push({
      key: `c${i}`,
      state: "open",
      terminals: [String(i), String(19 + i)],
    });
  for (let i = 1; i <= 8; i++)
    rows.push({
      key: `c${8 + i}`,
      state: "open",
      terminals: [String(39 + i), String(i)],
    });
  return rows;
}

export function crossSideCommonRows(count: number): RelayContactRowSpec[] {
  const rows: RelayContactRowSpec[] = [];
  for (let i = 1; i <= count; i++)
    rows.push({
      key: `a${i}`,
      state: "open",
      terminals: [`${i}1`, `${i}2`],
    });
  for (let i = 1; i <= count; i++)
    rows.push({
      key: `b${i}`,
      state: "closed",
      terminals: [`${i}4`, `${i}1`],
    });
  return rows;
}

export function sixAlternatingCommonRows(): RelayContactRowSpec[] {
  return [
    { key: "c1", state: "closed", terminals: ["111111", "12"] },
    { key: "c2", state: "open", terminals: ["333333", "14"] },
    { key: "c3", state: "closed", terminals: ["555555", "16"] },
    { key: "c4", state: "open", terminals: ["111111", "18"] },
    { key: "c5", state: "closed", terminals: ["333333", "20"] },
    { key: "c6", state: "open", terminals: ["555555", "22"] },
  ];
}
