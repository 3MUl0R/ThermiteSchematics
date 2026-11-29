import type { TerminalId } from "@thermite/compiler";

/** Minimum visible edge-to-edge white gap between distinct-origin dark strokes (mm). */
export const ATTACHMENT_VISIBLE_GAP_MM = 0.3;
/** Numerical reserve absorbed before outward 0.001 mm coordinate rounding. */
export const ATTACHMENT_NUMERICAL_RESERVE_MM = 0.002;
/** Effective dark-to-dark clearance including rounding reserve (mm). */
export const ATTACHMENT_EFFECTIVE_GAP_MM =
  ATTACHMENT_VISIBLE_GAP_MM + ATTACHMENT_NUMERICAL_RESERVE_MM;
/** Nominal track pitch covering worst-case 0.55 mm jumper attachments (mm). */
export const ATTACHMENT_TRACK_PITCH_MM = 0.9;
/** Minimum visible edge-to-edge gap between any lead/halo and a terminal label run (mm). */
export const ATTACHMENT_LABEL_CLEARANCE_MM = 0.5;
/** Effective label clearance including rounding reserve (mm). */
export const ATTACHMENT_EFFECTIVE_LABEL_CLEARANCE_MM =
  ATTACHMENT_LABEL_CLEARANCE_MM + ATTACHMENT_NUMERICAL_RESERVE_MM;
/** Worst-case attachment stroke width when port weight is unknown (jumper, mm). */
export const ATTACHMENT_MAX_STROKE_MM = 0.55;
/** Outer painted radius of circuitTerminal (r = 0.65, stroke-width = 0.30). */
export const ATTACHMENT_PIN_MARKER_RADIUS_MM = 0.8;
/** Legacy full-route white halo stroke width (mm). */
export const ATTACHMENT_LEGACY_HALO_MM = 0.8;
/** Default bounded search limits (deterministic, never wall-clock based). */
export const ATTACHMENT_DEFAULT_CANDIDATE_BUDGET = 32;
export const ATTACHMENT_DEFAULT_ATTEMPT_BUDGET = 2048;
export const ATTACHMENT_DEFAULT_SEARCH_BUDGET = 4096;
export const ATTACHMENT_DEFAULT_VALIDATION_BUDGET = 1_000_000;

export type AttachmentSide = "WEST" | "EAST" | "NORTH" | "SOUTH";

export interface AttachmentPoint {
  readonly x: number;
  readonly y: number;
}

export interface AttachmentBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export type AttachmentSegment = readonly [AttachmentPoint, AttachmentPoint];

export interface AttachmentDemand {
  readonly id: string;
  readonly appearanceId: string;
  readonly originKey: string;
  readonly functionKey: string;
  readonly rowIndex: number;
  readonly endIndex: 0 | 1;
  readonly pinId: string;
  readonly pinIndex: number;
  readonly terminal: TerminalId;
  readonly terminalKey: string;
  readonly netId: string;
  readonly origin: AttachmentPoint;
  readonly originSide: AttachmentSide;
  readonly target: AttachmentPoint;
  readonly targetSide: AttachmentSide;
  readonly actualStrokeMm: number;
  readonly reservedStrokeMm: number;
  readonly routable: boolean;
  readonly paintOrder: number;
}

export interface AttachmentTree {
  readonly originKey: string;
  readonly pinId: string;
  readonly terminal: TerminalId;
  readonly terminalKey: string;
  readonly netId: string;
  readonly origin: AttachmentPoint;
  readonly originSide: AttachmentSide;
  readonly demandIds: readonly string[];
  readonly segments: readonly AttachmentSegment[];
}

export type AttachmentObstacleKind =
  | "mark"
  | "mark-legend"
  | "non-contact-lead"
  | "pin-marker"
  | "terminal-label"
  | "row-text"
  | "gang"
  | "enclosure"
  | "winding"
  | "interface"
  | "core"
  | "boundary-text";

export interface AttachmentObstacle {
  readonly id: string;
  readonly kind: AttachmentObstacleKind;
  readonly box?: AttachmentBox;
  readonly segment?: AttachmentSegment;
  readonly halfStrokeMm: number;
  readonly clearanceMm: number;
  readonly allowedDemandIds?: readonly string[];
  readonly allowedOriginKey?: string;
  readonly allowedNetId?: string;
  readonly markOwner?: "contact" | "source";
}

export type AttachmentSearchBudgetKind =
  "candidate-attempts" | "validation-operations" | "search-assignments";

export interface AttachmentExhaustedBudget {
  readonly kind: AttachmentSearchBudgetKind;
  readonly limit: number;
}

export interface ValidationBudgetCounter {
  ops: number;
  readonly limit: number;
  hit: boolean;
}

export interface AttachmentTrack {
  readonly band: string;
  readonly axis: "u" | "v";
  readonly coord: number;
  readonly intervals: readonly (readonly [number, number])[];
  readonly originKey: string;
  readonly reservedStrokeMm: number;
}

export interface AttachmentCrossing {
  readonly point: AttachmentPoint;
  readonly underDemandId: string;
  readonly overDemandId: string;
  readonly underOriginKey: string;
  readonly overOriginKey: string;
  readonly underSegment: AttachmentSegment;
  readonly overSegment: AttachmentSegment;
  readonly overPaintOrder: number;
  readonly knockoutSegment: AttachmentSegment;
  readonly knockoutWidthMm: number;
  readonly knockoutBox: AttachmentBox;
}

export type AttachmentCapacityStage =
  "body" | "growth" | "exterior" | "search-limit";

export interface AttachmentCapacityFailure {
  readonly stage: AttachmentCapacityStage;
  readonly deviceUid: string;
  readonly designation: string;
  readonly demandIds: readonly string[];
  readonly terminalKeys: readonly string[];
  readonly functionKeys: readonly string[];
  readonly band: string;
  readonly clearanceMm: number;
  readonly availableSpanMm: number;
  readonly requiredSpanMm: number;
  readonly availableTracks: number;
  readonly requiredTracks: number;
  readonly blockingObstacles: readonly AttachmentObstacleKind[];
  readonly exhaustedBudget?: AttachmentExhaustedBudget;
  readonly reason: string;
}

export interface PlannedDemandRoute {
  readonly demand: AttachmentDemand;
  readonly points: readonly AttachmentPoint[];
  readonly legacySafe: boolean;
}

export type AttachmentPlanVariant = "legacy" | "routed" | "exteriorRail";

export interface NodeAttachmentPlan {
  readonly kind: "ok";
  readonly fingerprint: string;
  readonly variant: AttachmentPlanVariant;
  readonly demands: readonly AttachmentDemand[];
  readonly routes: readonly PlannedDemandRoute[];
  readonly trees: readonly AttachmentTree[];
  readonly crossings: readonly AttachmentCrossing[];
  readonly captionSegments: readonly AttachmentSegment[];
  readonly metrics: {
    readonly candidatesExplored: number;
    readonly backtracks: number;
    readonly candidateAttempts: number;
    readonly validationOps: number;
  };
}

export type AttachmentPlanResult =
  | NodeAttachmentPlan
  | {
      readonly kind: "capacity-failure";
      readonly failure: AttachmentCapacityFailure;
    };

export class AttachmentCapacityError extends Error {
  constructor(readonly failure: AttachmentCapacityFailure) {
    super(failure.reason);
    this.name = "AttachmentCapacityError";
  }
}
