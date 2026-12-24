/**
 * The twin proposes, over HTTP and on the demo's hourly pass (D-123). A run rehearses the bounded candidate set over the
 * last days of the log (`src/sim/propose.ts`) and stores only the single best change that beats the set-up in force by the
 * margin, as a proposal by `twin` for the owner to decide; nothing is applied. Every run writes one audit row of kind
 * `twin` whose `to` is `{text, figures}`: a sentence code built and the figures it uses, which the public timeline reads
 * as "noticed". On a real install it runs only when the owner asks (`POST /api/twin/propose`); a demo runs it on its
 * hourly retention pass, once per new day of log. Rehearsals run on Node only, so a Worker answers 501.
 */

import type { Context, Hono } from "hono";
import type { Config } from "../core/config.ts";
import type { Power } from "../core/levels.ts";
import { LeverError } from "../core/levers.ts";
import { ProposalError } from "../core/proposals.ts";
import { describeChange, proposeFrom, type TwinRun } from "../sim/propose.ts";
import type { TwinBasis } from "../sim/rehearse.ts";
import type { Session, Store } from "../store/store.ts";
import type { Actor } from "./config-versions.ts";
import { ApiError, type Env } from "./errors.ts";
import type { ProposalsHandle } from "./proposals.ts";

/** The twin as an actor: it may propose, as a manager may; only the owner decides. */
export const TWIN: Actor = { user: "twin", role: "manager" };
/** Where a demo remembers the log days of its last run, so the hourly pass runs once per new day. */
export const TWIN_BASIS = "twin_basis";

export interface TwinDeps {
  store: Store;
  now: () => number;
  requirePower: (c: Context<Env>, power: Power) => Session;
  config: () => Config;
  /** The basis of a rehearsal (cached by the app per business day and config); undefined where the twin doesn't run. */
  basis?: () => TwinBasis | { reason: string };
  proposals: () => ProposalsHandle | undefined;
}

export interface TwinResult extends TwinRun {
  proposal?: number;
}

export interface TwinHandle {
  /**
   * One run; `whenNew` skips it (returning undefined) when the log has no day the last run didn't see. Undefined also
   * where the twin doesn't run.
   */
  run(opts?: { whenNew?: boolean }): TwinResult | undefined;
}

export function registerTwin(http: Hono<Env>, deps: TwinDeps): TwinHandle {
  const { store, now } = deps;

  function record(r: TwinResult): void {
    store.addAudit({
      at: now(),
      by: TWIN.user,
      level: TWIN.role,
      kind: "twin",
      key: "run",
      from: null,
      to: { text: r.text, figures: r.figures },
      ...(r.proposal === undefined ? {} : { proposal: r.proposal }),
    });
  }

  function run(opts: { whenNew?: boolean } = {}): TwinResult | undefined {
    if (deps.basis === undefined) return undefined;
    const basis = deps.basis();
    if ("reason" in basis) {
      if (opts.whenNew) return undefined;
      const r: TwinResult = { text: `Nothing to rehearse: ${basis.reason}.`, figures: {} };
      record(r);
      return r;
    }
    const seen = basis.days.join(",");
    if (opts.whenNew && store.meta(TWIN_BASIS) === seen) return undefined;
    store.setMeta(TWIN_BASIS, seen);
    const config = deps.config();
    const found = proposeFrom(config, basis);
    let result: TwinResult = found;
    const pick = found.pick;
    if (pick !== undefined) {
      const same = JSON.stringify(pick.change);
      const open = store
        .proposals(50)
        .find((p) => p.status === "proposed" && p.by === TWIN.user && JSON.stringify(p.change) === same);
      if (open !== undefined) {
        const { pick: _, ...rest } = found;
        result = {
          ...rest,
          text: `Still waiting for the owner on ${describeChange(pick.change, config)} (proposal ${open.id}).`,
        };
      } else {
        try {
          const p = deps.proposals()?.propose({ change: pick.change, why: pick.why }, TWIN, pick.evidence, {
            rehearsed: true,
            forecast: pick.forecast,
          });
          if (p !== undefined) result = { ...found, proposal: p.id };
        } catch (e) {
          if (!(e instanceof LeverError || e instanceof ProposalError)) throw e;
          const { pick: _, ...rest } = found;
          result = {
            ...rest,
            text: `${found.text.replace(/; proposed to the owner\.$/, "")}, but it was refused: ${e.message}.`,
          };
        }
      }
    }
    record(result);
    return result;
  }

  // The owner asks the twin to look now: any install where it runs; a Worker can't afford a rehearsal (D-122).
  http.post("/api/twin/propose", (c) => {
    deps.requirePower(c, "proposals.decide");
    if (deps.basis === undefined) {
      throw new ApiError(
        501,
        "not_here",
        "expected an install that runs the twin (plain Node), found a Worker: a rehearsal costs more CPU than a free-plan request allows (D-122)",
      );
    }
    const r = run() as TwinResult;
    const { pick: _, ...shown } = r;
    return c.json({ run: shown });
  });

  return { run };
}
