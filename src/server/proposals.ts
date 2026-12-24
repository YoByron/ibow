/**
 * A living config over HTTP (D-113 to D-117): the catalog and stations as versions (read, change, restore), the one
 * audit trail, and proposals. An agent or a person proposes a change to an allowed lever (`src/core/levers.ts`); the
 * owner approves, rejects or reverts it; an approved one applies through the same function a person's change goes
 * through, so it is validated and audited the same way. Expiry and the 7-day measure are worked out when the list is
 * read, so nothing polls and nothing moves by itself.
 */

import type { Context, Hono } from "hono";
import type { Measured, Rehearsal } from "../core/forecast.ts";
import { addDays } from "../core/insights.ts";
import type { Power } from "../core/levels.ts";
import { type Change, LEVERS, type LeverContext, LeverError, NEVER, parseChange } from "../core/levers.ts";
import {
  type Evidence,
  expired,
  expiresAt,
  expiryHours,
  MEASURE_DAYS,
  METRICS,
  type Metric,
  move,
  type Proposal,
  ProposalError,
  parseMetric,
  parseWhy,
  rollbackOf,
  verdictOf,
} from "../core/proposals.ts";
import { dayKey } from "../core/tokens.ts";
import { forecastError } from "../sim/rehearse.ts";
import type { ConfigKind, Session, Store } from "../store/store.ts";
import { type Actor, CONFIG_KINDS, type LiveConfig, NoSuchVersion } from "./config-versions.ts";
import { ApiError, type Env } from "./errors.ts";
import * as input from "./input.ts";

/** What a change touches: its value in force and how to apply it, the same function a person's change goes through. */
export interface LeverHandle {
  context(): LeverContext;
  current(change: Change): unknown;
  apply(change: Change, by: Actor, note: { why?: string; proposal?: number }): void;
  /** An item's id for a name the analyst used ("Masala Soda"), or undefined. */
  itemByName(name: string): string | undefined;
}

export interface ProposalsDeps {
  store: Store;
  now: () => number;
  timeZone: string;
  requirePower: (c: Context<Env>, power: Power) => Session;
  levers: LeverHandle;
  live: LiveConfig;
  /** Called after a config version is put in force, so the app rebuilds what it serves. */
  configChanged: () => void;
  /**
   * The twin in this process (Node, D-122): rehearses a change at propose time and measures an approved one's days from
   * the log. Without it (a Worker) a proposal carries `rehearsed: false` with why, and no `measured`.
   */
  twin?: { rehearse(change: Change): Rehearsal; measure(days: readonly string[]): Measured };
}

/** Why a proposal on a Worker install carries no rehearsal (D-122). */
export const NOT_REHEARSED_HERE =
  "rehearsals run on Node installs only: one costs more CPU than a Cloudflare free-plan request allows (D-122)";

export interface ProposalsHandle {
  /** Stores a proposal after checking its change; throws `LeverError` or `ProposalError` with the reason. */
  propose(
    raw: { change: unknown; why: unknown; metric?: unknown; expiresInHours?: unknown },
    by: Actor,
    evidence?: Evidence[],
    /** A rehearsal already made of this change (the twin's), stored instead of making another. */
    rehearsal?: Rehearsal,
  ): Proposal;
  /** Records a refused proposal in the audit trail (and the log), with why. */
  refused(reason: string, by: Actor): void;
}

const SHOWN = 50;
const AUDIT_SHOWN = 100;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function registerProposals(http: Hono<Env>, deps: ProposalsDeps): ProposalsHandle {
  const { store, now, requirePower, levers, live } = deps;
  const today = () => dayKey(now(), deps.timeZone);
  const rehearsalOf = (change: Change): Rehearsal =>
    deps.twin === undefined ? { rehearsed: false, reason: NOT_REHEARSED_HERE } : deps.twin.rehearse(change);

  async function body(c: Context): Promise<Record<string, unknown>> {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new ApiError(400, "bad_json", "expected a JSON body, found something that does not parse");
    }
    return input.object(raw);
  }

  function kindOf(c: Context): ConfigKind {
    const kind = c.req.param("kind") as ConfigKind;
    if (!CONFIG_KINDS.includes(kind)) {
      throw new ApiError(404, "no_such_config", `expected one of ${CONFIG_KINDS.join(", ")}, found ${kind}`);
    }
    return kind;
  }

  function guard<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (e instanceof LeverError || e instanceof ProposalError) {
        throw new ApiError(e.code === "bad_state" ? 409 : 400, e.code, e.message.replace(/^\w+: /, ""));
      }
      if (e instanceof NoSuchVersion) throw new ApiError(404, "no_such_version", e.message.replace(/^\w+: /, ""));
      throw e;
    }
  }

  // ── Config versions ────────────────────────────────────────────────────────────────────────────────────────────

  // The body in force is also the export: a file that would seed the same config.
  http.get("/api/config/:kind", (c) => {
    requirePower(c, "config.edit");
    const kind = kindOf(c);
    return c.json({ kind, version: live.version(kind), body: live.body(kind) });
  });

  http.get("/api/config/:kind/versions", (c) => {
    requirePower(c, "config.edit");
    const kind = kindOf(c);
    return c.json({ kind, inForce: live.version(kind), versions: store.configVersions(kind, SHOWN) });
  });

  http.put("/api/config/:kind", async (c) => {
    const s = requirePower(c, "config.edit");
    const kind = kindOf(c);
    const b = await body(c);
    const why = b.why === undefined ? undefined : guard(() => parseWhy(b.why));
    const v = live.save(kind, b.body, s, { source: "person", ...(why === undefined ? {} : { why }) }, now());
    deps.configChanged();
    return c.json({ version: v });
  });

  http.post("/api/config/:kind/restore", async (c) => {
    const s = requirePower(c, "config.edit");
    const kind = kindOf(c);
    const b = await body(c);
    if (typeof b.version !== "number" || !Number.isInteger(b.version)) {
      throw new ApiError(400, "bad_version", `expected a version number, found ${JSON.stringify(b.version)}`);
    }
    const why = b.why === undefined ? undefined : guard(() => parseWhy(b.why));
    const v = guard(() => live.restore(kind, b.version as number, s, why, now()));
    deps.configChanged();
    return c.json({ version: v });
  });

  http.get("/api/audit", (c) => {
    requirePower(c, "proposals.decide");
    return c.json({ audit: store.auditTrail(AUDIT_SHOWN) });
  });

  // ── Proposals ──────────────────────────────────────────────────────────────────────────────────────────────────

  function audit(p: Proposal, from: string, by: Actor, why?: string): void {
    store.addAudit({
      at: now(),
      by: by.user,
      level: by.role,
      kind: "proposal",
      key: `p${p.id}`,
      from,
      to: p.status,
      proposal: p.id,
      ...(why === undefined ? {} : { why }),
    });
  }

  /** The metric summed over business days (stored day totals; a day with no orders counts 0). */
  function metricOver(metric: Metric, days: readonly string[]): number {
    let n = 0;
    for (const r of store.dayRecords(days, deps.timeZone).values())
      n += metric === "orders" ? r.orders : r.orderedMinor;
    return n;
  }
  const span = (first: string, n: number) => Array.from({ length: n }, (_, i) => addDays(first, i));

  /** Expires what waited too long and measures what has had its 7 days; a worse result raises a proposed revert. */
  function settle(p: Proposal): Proposal {
    const at = now();
    const e = expired(p, at);
    if (e !== p) {
      store.saveProposal(e);
      audit(e, "proposed", { user: "expiry", role: "owner" });
      return e;
    }
    if (p.status !== "approved" || p.after !== undefined || p.decidedAt === undefined) return p;
    const approvedDay = dayKey(p.decidedAt, deps.timeZone);
    if (today() < addDays(approvedDay, MEASURE_DAYS + 1)) return p;
    const afterDays = span(addDays(approvedDay, 1), MEASURE_DAYS);
    const after = metricOver(p.metric, afterDays);
    const before = p.before ?? 0;
    // What the log shows over the same days (M20), beside the forecast made when it was proposed.
    const waits = deps.twin?.measure(afterDays);
    const measured: Proposal = {
      ...p,
      after,
      verdict: verdictOf(before, after),
      ...(waits === undefined
        ? {}
        : {
            measured:
              p.rehearsal?.rehearsed === true
                ? { ...waits, p90Error: Math.round(forecastError(p.rehearsal.forecast, waits) * 1000) / 1000 }
                : waits,
          }),
    };
    store.saveProposal(measured);
    if (measured.verdict === "worse") {
      // Never an automatic revert: a proposal the owner decides, like any other.
      store.addProposal({
        status: "proposed",
        at,
        by: "measure",
        level: "owner",
        change: rollbackOf(p),
        from: p.change.to,
        why: `${METRICS[p.metric]}: ${before} in the ${MEASURE_DAYS} days before proposal ${p.id} was approved, ${after} in the ${MEASURE_DAYS} days after. Revert it?`,
        evidence: [
          { key: "before", label: `${METRICS[p.metric]}, before`, value: String(before) },
          { key: "after", label: `${METRICS[p.metric]}, after`, value: String(after) },
        ],
        expiresAt: expiresAt(at, 7 * 24),
        metric: p.metric,
        revertOf: p.id,
        rehearsal: rehearsalOf(rollbackOf(p)),
      });
    }
    return measured;
  }

  function load(c: Context): Proposal {
    const id = Number(c.req.param("id"));
    const p = Number.isInteger(id) ? store.proposal(id) : undefined;
    if (p === undefined)
      throw new ApiError(404, "no_such_proposal", `expected a stored proposal id, found ${c.req.param("id")}`);
    return settle(p);
  }

  const view = (p: Proposal) => ({ ...p, rollback: rollbackOf(p) });

  http.get("/api/proposals", (c) => {
    requirePower(c, "proposals.make");
    for (const p of store.proposals(SHOWN)) settle(p);
    // Read again, so a revert raised just now by a worse result is listed with the rest.
    return c.json({ proposals: store.proposals(SHOWN).map(view), levers: LEVERS, never: NEVER, metrics: METRICS });
  });

  function propose(
    raw: { change: unknown; why: unknown; metric?: unknown; expiresInHours?: unknown },
    by: Actor,
    evidence: Evidence[] = [],
    rehearsal?: Rehearsal,
  ): Proposal {
    const r = raw.change as Record<string, unknown> | null;
    // The analyst names items as it saw them in the figures; a target that is an item's name becomes its id.
    let resolved = raw.change;
    if (typeof r === "object" && r !== null && (r.lever === "availability" || r.lever === "count")) {
      const id = typeof r.target === "string" ? levers.itemByName(r.target) : undefined;
      if (id !== undefined) resolved = { ...r, target: id };
    }
    const change = parseChange(resolved, levers.context());
    const why = parseWhy(raw.why);
    const metric = parseMetric(raw.metric);
    const hours = expiryHours(raw.expiresInHours);
    const from = levers.current(change);
    if (same(from, change.to)) {
      throw new ProposalError(
        "bad_proposal",
        `${change.lever} ${change.target}: expected a change, found it already ${JSON.stringify(from)}`,
      );
    }
    const at = now();
    const p = store.addProposal({
      status: "proposed",
      at,
      by: by.user,
      level: by.role,
      change,
      from,
      why,
      evidence,
      expiresAt: expiresAt(at, hours),
      metric,
      // Every new proposal carries its rehearsal, made now over the last days of the log (D-122).
      rehearsal: rehearsal ?? rehearsalOf(change),
    });
    audit(p, "none", by, why);
    return p;
  }

  http.post("/api/proposals", async (c) => {
    const s = requirePower(c, "proposals.make");
    const b = await body(c);
    const p = guard(() =>
      propose({ change: b.change, why: b.why, metric: b.metric, expiresInHours: b.expiresInHours }, s),
    );
    return c.json({ proposal: view(p) }, 201);
  });

  http.post("/api/proposals/:id/approve", (c) => {
    const s = requirePower(c, "proposals.decide");
    const p = load(c);
    const next = guard(() => move(p, "approved", s.user, now()));
    // Checked again against what the install has now: an item deleted since, a layout that no longer fits.
    const change = guard(() => parseChange(p.change, levers.context()));
    const inForce = levers.current(change);
    if (!same(inForce, p.from)) {
      throw new ApiError(
        409,
        "stale",
        `expected ${change.lever} ${change.target} to be ${JSON.stringify(p.from)} as when it was proposed, found ${JSON.stringify(inForce)}; propose it again`,
      );
    }
    levers.apply(change, s, { why: p.why, proposal: p.id });
    const approvedDay = dayKey(now(), deps.timeZone);
    const approved: Proposal = {
      ...next,
      before: metricOver(p.metric, span(addDays(approvedDay, -MEASURE_DAYS), MEASURE_DAYS)),
    };
    store.saveProposal(approved);
    audit(approved, "proposed", s);
    // A revert raised by a worse result, approved, reverts the proposal it was raised for.
    if (p.revertOf !== undefined) {
      const original = store.proposal(p.revertOf);
      if (original?.status === "approved") {
        const reverted = move(original, "reverted", s.user, now());
        store.saveProposal(reverted);
        audit(reverted, "approved", s);
      }
    }
    deps.configChanged();
    return c.json({ proposal: view(approved) });
  });

  http.post("/api/proposals/:id/reject", (c) => {
    const s = requirePower(c, "proposals.decide");
    const p = load(c);
    const rejected = guard(() => move(p, "rejected", s.user, now()));
    store.saveProposal(rejected);
    audit(rejected, "proposed", s);
    return c.json({ proposal: view(rejected) });
  });

  http.post("/api/proposals/:id/revert", (c) => {
    const s = requirePower(c, "proposals.decide");
    const p = load(c);
    const reverted = guard(() => move(p, "reverted", s.user, now()));
    const back = guard(() => parseChange(rollbackOf(p), levers.context()));
    const inForce = levers.current(p.change);
    if (!same(inForce, p.change.to)) {
      throw new ApiError(
        409,
        "moved",
        `expected ${p.change.lever} ${p.change.target} to be ${JSON.stringify(p.change.to)} as the proposal left it, found ${JSON.stringify(inForce)}; someone changed it since`,
      );
    }
    levers.apply(back, s, { why: `revert of proposal ${p.id}`, proposal: p.id });
    store.saveProposal(reverted);
    audit(reverted, "approved", s);
    deps.configChanged();
    return c.json({ proposal: view(reverted) });
  });

  return {
    propose,
    refused(reason, by) {
      console.warn(`ibow: a proposal was refused: ${reason}`);
      store.addAudit({
        at: now(),
        by: by.user,
        level: by.role,
        kind: "proposal",
        key: "refused",
        from: null,
        to: reason,
      });
    },
  };
}
