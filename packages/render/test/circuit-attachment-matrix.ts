import type {
  ExtraFunctionSpec,
  RelayContactRowSpec,
  RelayFixtureOptions,
} from "./circuit-attachment-fixtures.js";

export type MixedOriginKind =
  "none" | "coil" | "channel" | "interface" | "source";

export interface MatrixCase {
  readonly id: string;
  readonly commons: number;
  readonly flow: "left-to-right" | "top-to-bottom";
  readonly size: "letter" | "a4" | "tabloid" | "a3";
  readonly orientation: "portrait" | "landscape";
  readonly layout: "compact" | "standard";
  readonly crossSide: boolean;
  readonly tieSameNet: boolean;
  readonly longLabels: boolean;
  readonly mixedFunction: MixedOriginKind;
  readonly contactsPerCommon: number;
  readonly stress?: boolean;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function contactsCountFor(commons: number, fi: number, si: number): number {
  if (commons === 1) return 4;
  if (commons === 2) return (fi + si) % 2 === 0 ? 4 : 3;
  // Every common count 3..8 has at least two 4-contact cases across both flows
  // (a3 in both LTR and TTB, plus tabloid alternating 4/3) while varying 2/3/4 density.
  if (si === 3) return 4;
  if (si === 2) return (fi + commons) % 2 === 0 ? 4 : 3;
  if (si === 1) return (fi + commons) % 2 === 0 ? 3 : 2;
  return 2;
}

function mixedOriginFor(
  commons: number,
  ci: number,
  fi: number,
  si: number,
): MixedOriginKind {
  const kinds: readonly MixedOriginKind[] = [
    "none",
    "coil",
    "channel",
    "interface",
    "source",
  ];
  if (commons <= 4) return kinds[(ci + fi + si) % kinds.length] ?? "none";
  return (ci + fi + si) % 3 === 2 ? "coil" : "none";
}

/** All 64 (common counts 1-8 x LTR/TTB x letter/a4/tabloid/a3) property matrix cases. */
export function generatePropertyMatrix(): MatrixCase[] {
  const counts = [1, 2, 3, 4, 5, 6, 7, 8] as const;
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
        const mixedFunction = mixedOriginFor(commons, ci, fi, si);
        const contactsPerCommon = contactsCountFor(commons, fi, si);
        const tag = mixedFunction === "none" ? "" : `-${mixedFunction}`;
        cases.push({
          id: `m-${commons}c-${contactsPerCommon}r-${flow}-${size}-${layout}${tag}`,
          commons,
          flow,
          size,
          orientation,
          layout,
          crossSide,
          tieSameNet,
          longLabels,
          mixedFunction,
          contactsPerCommon,
        });
      }
    }
  }
  return cases;
}

/**
 * Deterministic 32-case stratified subset of the 64-case matrix for Chromium painted
 * verification (4 cases per common count 1-8, both LTR and TTB on every common count,
 * all 4 paper sizes, 4 contacts/common, mixed nets, and all 5 mixed-function origin kinds).
 */
export function selectStratifiedPaintedSubset(
  matrix: readonly MatrixCase[],
): readonly { readonly idx: number; readonly tc: MatrixCase }[] {
  const indices = [
    0, 2, 5, 7, 8, 10, 13, 15, 16, 19, 21, 23, 24, 26, 29, 31, 32, 35, 37, 38,
    40, 45, 46, 47, 49, 52, 54, 55, 56, 61, 62, 63,
  ];
  return indices.map((idx) => {
    const tc = matrix[idx];
    if (!tc) throw new Error(`Missing matrix index ${idx}`);
    return { idx, tc };
  });
}

/** Stress cases for common counts 12 and 16 in both LTR and TTB. */
export function generateStressMatrix(): MatrixCase[] {
  const specs: readonly [
    number,
    "left-to-right" | "top-to-bottom",
    "tabloid" | "a3",
    boolean,
  ][] = [
    [12, "top-to-bottom", "a3", false],
    [12, "top-to-bottom", "tabloid", true],
    [12, "left-to-right", "a3", true],
    [16, "top-to-bottom", "a3", false],
    [16, "top-to-bottom", "tabloid", true],
    [16, "left-to-right", "a3", true],
  ];
  return specs.map(([commons, flow, size, crossSide]) => ({
    id: `stress-${commons}c-4r-${flow}-${size}${crossSide ? "-x" : ""}`,
    commons,
    flow,
    size,
    orientation: "landscape",
    layout: "compact",
    crossSide,
    tieSameNet: false,
    longLabels: false,
    mixedFunction: "none",
    contactsPerCommon: 4,
    stress: true,
  }));
}

function buildExtraForMixed(
  mixed: MixedOriginKind,
  sharedTerm: string,
): {
  symbol?: string;
  includeCoil?: boolean;
  coilTerminals?: readonly [string, string];
  extraFunctions?: readonly ExtraFunctionSpec[];
} {
  if (mixed === "coil")
    return { includeCoil: true, coilTerminals: [sharedTerm, "A2"] };
  if (mixed === "channel")
    return {
      symbol: "thermite:io-module",
      extraFunctions: [
        {
          key: "ch1",
          kind: "channel",
          direction: "input",
          terminals: [sharedTerm],
        },
      ],
    };
  if (mixed === "interface")
    return {
      symbol: "thermite:io-module",
      extraFunctions: [
        { key: "iface", kind: "other", terminals: [sharedTerm, "X2"] },
      ],
    };
  if (mixed === "source")
    return {
      symbol: "thermite:io-module",
      extraFunctions: [{ key: "src", kind: "source", terminals: [sharedTerm] }],
    };
  return {};
}

/** Deterministically build RelayFixtureOptions for one matrix case. */
export function buildMatrixFixtureOptions(
  tc: MatrixCase,
  seedOffset = 0,
): { options: RelayFixtureOptions; expectedLeads: number } {
  const rand = mulberry32(6672026 + seedOffset * 7919);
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
  const jumpers: [string, string][] =
    tc.tieSameNet && commons[0] && commons[1] ? [[commons[0], commons[1]]] : [];
  const mixed = buildExtraForMixed(tc.mixedFunction, commons[0] ?? "1");
  return {
    options: {
      name: tc.id,
      rows,
      extraWires,
      jumpers,
      ...mixed,
      flow: tc.flow,
      layout: tc.layout,
      page: { size: tc.size, orientation: tc.orientation, marginMm: 10 },
    },
    expectedLeads: rows.length * 2 + (tc.mixedFunction === "coil" ? 2 : 0),
  };
}
