/**
 * Proposals (D-116): a typed change to one allowed lever, the evidence behind it, an expiry and its rollback. States move
 * proposed → approved | rejected | expired, and approved → reverted; nothing moves by itself except an expiry, and no
 * revert is ever automatic. An approved proposal records its metric before, and after `MEASURE_DAYS` the after; a worse
 * result raises a proposed revert for the owner to decide. Pure: the store keeps them, the server applies them.
 */

import type { Measured, Rehearsal } from "./forecast.ts";
import type { Level } from "./levels.ts";
import type { Change } from "./levers.ts";

export type ProposalStatus = "proposed" | "approved" | "rejected" | "expired" | "reverted";

/** What a proposal is measured by: each over `MEASURE_DAYS` whole business days, more is better. */
export const METRICS = {
  orders: "Orders placed over 7 days",
  ordered: "Ordered over 7 days: value of the orders placed, in minor units",
} as const;
export type Metric = keyof typeof METRICS;

export const MEASURE_DAYS = 7;
export const DEFAULT_EXPIRY_HOURS = 72;
export const MAX_EXPIRY_HOURS = 14 * 24;
export const MAX_WHY = 500;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** A figure the evidence cites, as the analyst saw it (D-027). */
export interface Evidence {
  key: string;
  label: string;
  value: string;
}

export interface Proposal {
  id: number;
  status: ProposalStatus;
  at: number;
  /** Who proposed: a person's id, `analyst`, `twin` (the code proposer, D-123), or `measure` for a revert raised by a worse result. */
  by: string;
  level: Level;
  change: Change;
  /** The lever's value when it was proposed; approving needs it unchanged, reverting puts it back. */
  from: unknown;
  why: string;
  evidence: Evidence[];
  expiresAt: number;
  metric: Metric;
  decidedAt?: number;
  decidedBy?: string;
  revertedAt?: number;
  revertedBy?: string;
  /** The metric over the days before the approval, and over the days from it, once they are over. */
  before?: number;
  after?: number;
  verdict?: "better" | "same" | "worse";
  /** Set on a revert raised by a worse result: the proposal it would undo. */
  revertOf?: number;
  /** The rehearsal made when it was proposed (M20); absent on proposals from before it. */
  rehearsal?: Rehearsal;
  /** What the log shows over the measured days after approval (M20). */
  measured?: Measured;
}

export type ProposalErrorCode = "bad_state" | "bad_proposal";

export class ProposalError extends Error {
  readonly code: ProposalErrorCode;
  constructor(code: ProposalErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "ProposalError";
    this.code = code;
  }
}

/** The change that undoes an approved proposal: the same lever, back to what it was. */
export function rollbackOf(p: Pick<Proposal, "change" | "from">): Change {
  return { ...p.change, to: p.from };
}

/** A proposal still waiting past its expiry is expired; anything else is returned as it is. */
export function expired(p: Proposal, now: number): Proposal {
  return p.status === "proposed" && now >= p.expiresAt ? { ...p, status: "expired" } : p;
}

const NEXT: Readonly<Record<ProposalStatus, readonly ProposalStatus[]>> = {
  proposed: ["approved", "rejected", "expired"],
  approved: ["reverted"],
  rejected: [],
  expired: [],
  reverted: [],
};

/** Moves a proposal to `to` by `by` at `at`, or throws `bad_state` naming the state it is in. */
export function move(p: Proposal, to: ProposalStatus, by: string, at: number): Proposal {
  if (!NEXT[p.status].includes(to)) {
    const from = NEXT[p.status];
    throw new ProposalError(
      "bad_state",
      `proposal ${p.id}: expected a ${to === "reverted" ? "approved" : "proposed"} proposal, found it ${p.status}${from.length === 0 ? " (final)" : ""}`,
    );
  }
  if (to === "reverted") return { ...p, status: to, revertedAt: at, revertedBy: by };
  return { ...p, status: to, decidedAt: at, decidedBy: by };
}

/** Hours until a new proposal expires: the default, or what was asked within 1 hour and 14 days. */
export function expiryHours(raw: unknown): number {
  if (raw === undefined) return DEFAULT_EXPIRY_HOURS;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > MAX_EXPIRY_HOURS) {
    throw new ProposalError(
      "bad_proposal",
      `expiresInHours: expected a whole number from 1 to ${MAX_EXPIRY_HOURS}, found ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

export function parseMetric(raw: unknown): Metric {
  if (raw === undefined) return "orders";
  if (typeof raw === "string" && raw in METRICS) return raw as Metric;
  throw new ProposalError(
    "bad_proposal",
    `metric: expected one of ${Object.keys(METRICS).join(", ")}, found ${JSON.stringify(raw)}`,
  );
}

export function parseWhy(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > MAX_WHY) {
    throw new ProposalError(
      "bad_proposal",
      `why: expected a reason of 1 to ${MAX_WHY} characters, found ${typeof raw === "string" ? `${raw.length} characters` : JSON.stringify(raw)}`,
    );
  }
  return raw.trim();
}

/** Whether an approved proposal's after-period is over and not measured yet. */
export function dueForMeasure(p: Proposal, now: number): boolean {
  return (
    p.status === "approved" &&
    p.after === undefined &&
    p.decidedAt !== undefined &&
    now >= p.decidedAt + MEASURE_DAYS * DAY_MS
  );
}

/** Better, the same or worse: more of either metric is better. */
export function verdictOf(before: number, after: number): "better" | "same" | "worse" {
  return after > before ? "better" : after < before ? "worse" : "same";
}

export const expiresAt = (at: number, hours: number): number => at + hours * HOUR_MS;
