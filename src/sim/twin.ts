/** The twin's day-level entry points over a store and a config: what `npm run twin` runs, kept testable here. */

import { addDays } from "../core/calendar.ts";
import type { Config } from "../core/config.ts";
import type { Store } from "../store/store.ts";
import { type Calibration, calibrate } from "./calibrate.ts";
import type { KnownConfig } from "./estimate.ts";
import { basisOf, LOOKBACK_DAYS, type LogDay, REHEARSAL_DAYS, type TwinBasis } from "./rehearse.ts";
import { ticketsFromFacts } from "./tickets.ts";

/** `staff` from stations.json and `prepSeconds` from the catalog, where the owner wrote them. */
export function knownFrom(config: Config): KnownConfig {
  const staff = new Map(config.stations.flatMap((s) => (s.staff === undefined ? [] : [[s.id, s.staff] as const])));
  const prepMs = new Map(
    [...config.items.values()].flatMap(({ item }) =>
      item.prepSeconds === undefined ? [] : [[item.id, item.prepSeconds * 1000] as const],
    ),
  );
  return { staff, prepMs };
}

/** Calibrates the model on one business day of the store's operational log; fails loudly on a day with no orders. */
export function calibrateDay(store: Store, config: Config, day: string, seed = 1): Calibration {
  const tickets = ticketsFromFacts(store.oplogDay(day));
  if (tickets.length === 0) {
    throw new Error(
      `calibrateDay: expected orders in the operational log on ${day}, found none; pick a day with orders (--day YYYY-MM-DD)`,
    );
  }
  return calibrate(tickets, knownFrom(config), seed);
}

/**
 * The log days a rehearsal reads: from yesterday back over `LOOKBACK_DAYS`, stopping once `REHEARSAL_DAYS` with orders
 * are found (a 300-order day is about 2,300 facts read), oldest first.
 */
export function logDays(store: Store, today: string): LogDay[] {
  const out: LogDay[] = [];
  for (let k = 1; k <= LOOKBACK_DAYS && out.length < REHEARSAL_DAYS; k++) {
    const day = addDays(today, -k);
    const tickets = ticketsFromFacts(store.oplogDay(day));
    if (tickets.length > 0) out.unshift({ day, tickets });
  }
  return out;
}

/** The basis of a rehearsal from the store's log (`basisOf` over `logDays`). */
export function basisFromStore(store: Store, config: Config, today: string): TwinBasis | { reason: string } {
  return basisOf(logDays(store, today), config);
}
