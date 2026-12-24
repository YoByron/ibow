/**
 * The twin's public timeline over HTTP (D-126): `GET /api/twin/timeline?limit=`, no session, behind `features.twinPage`
 * (D-125), a 404 like any unknown path while it is off. Built by `src/core/twin-timeline.ts` from the newest proposals and
 * the audit rows of kind `twin`. The page itself and its season report are static files (`static.ts`, the Worker's
 * assets). Read cost: one audit row per request while nothing changed; a rebuild reads at most `limit` proposals and
 * `limit` notes, at most once per change to the audit trail and once per `TTL_MS` (a proposal's measure writes no audit).
 */

import type { Hono } from "hono";
import type { TimelineEntry } from "../core/forecast.ts";
import { buildTimeline, TIMELINE_DEFAULT, TIMELINE_MAX, type TimelineNames } from "../core/twin-timeline.ts";
import type { Store } from "../store/store.ts";
import { ApiError, type Env } from "./errors.ts";

/** How long a built timeline stands when the audit trail has not moved. */
export const TTL_MS = 5 * 60_000;

export interface TwinDeps {
  store: Store;
  now: () => number;
  /** Whether the page is switched on now (`features.twinPage`). */
  on: () => boolean;
  names: () => TimelineNames;
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return TIMELINE_DEFAULT;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > TIMELINE_MAX) {
    throw new ApiError(400, "bad_limit", `limit: expected a whole number from 1 to ${TIMELINE_MAX}, found ${raw}`);
  }
  return n;
}

export function registerTwin(http: Hono<Env>, deps: TwinDeps): void {
  const { store, now } = deps;
  let cached: { limit: number; mark: number; at: number; entries: TimelineEntry[] } | undefined;

  http.get("/api/twin/timeline", async (c, next) => {
    if (!deps.on()) return next();
    const limit = parseLimit(c.req.query("limit"));
    const at = now();
    // Every proposal's move and every note writes an audit row, so the newest row's id says whether anything changed.
    const mark = store.auditTrail(1)[0]?.id ?? 0;
    if (cached === undefined || cached.limit !== limit || cached.mark !== mark || at - cached.at > TTL_MS) {
      const notes = store.auditTrail(limit, "twin");
      const { entries, skipped } = buildTimeline(store.proposals(limit), notes, deps.names(), limit, at);
      if (skipped > 0) {
        console.warn(
          `ibow: the twin's timeline left out ${skipped} note(s): expected { text, figures? }, found another shape`,
        );
      }
      cached = { limit, mark, at, entries };
    }
    return c.json({ entries: cached.entries }, 200, { "cache-control": "no-cache" });
  });
}
