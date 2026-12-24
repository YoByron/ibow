/**
 * Estimates the station model's parameters from a day's tickets (D-111). Everything is a count, a median or a maximum:
 * no fitting, so the same day always gives the same figures, and each figure says where it came from.
 * - An item's work time: the median work of tickets holding that item alone; an item never alone, the median work of the
 *   tickets holding it (an upper bound, marked `shared`); `prepSeconds` in the catalog wins over both.
 * - A station's staff: the most tickets it ever had in work at once; `staff` in stations.json wins.
 * - Pickup: placed to started, for tickets placed while someone at the station was free.
 * - Spread: each ticket's real work over its predicted work. Carry: ready to handed over.
 * A ticket without a start (the station tapped Ready without Start) gives no work time; at a station with none started,
 * work is measured from placing, so it includes the queue, and the report says so.
 */

import type { ModelParams, StationParams } from "./model.ts";
import { predictedMs } from "./model.ts";
import type { Ticket } from "./tickets.ts";

export type Source = "config" | "alone" | "shared" | "log";

export interface StationEstimate extends StationParams {
  id: string;
  staffFrom: "config" | "log";
  /** Tickets placed, those with a start and a ready time, and those ready. */
  tickets: number;
  timed: number;
  ready: number;
  /** True when no ticket had a start: work was measured from placing. */
  startUnknown: boolean;
}

export interface Estimate {
  params: ModelParams;
  stations: StationEstimate[];
  items: { item: string; station: string; prepMs: number; from: Source; samples: number }[];
}

export interface KnownConfig {
  /** `staff` from stations.json, by station id. */
  staff?: ReadonlyMap<string, number>;
  /** `prepSeconds` from the catalog, by item id, in ms. */
  prepMs?: ReadonlyMap<string, number>;
}

export function median(xs: readonly number[]): number {
  return quantile(xs, 0.5);
}

/** Nearest-rank quantile; 0 for an empty list. */
export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] as number;
}

/** The most intervals open at once (an interval holds its start, not its end). */
function peak(intervals: readonly [number, number][]): number {
  const edges = intervals.flatMap(([a, b]): [number, number][] => [
    [a, 1],
    [b, -1],
  ]);
  edges.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let n = 0;
  let most = 0;
  for (const [, d] of edges) {
    n += d;
    most = Math.max(most, n);
  }
  return most;
}

export function estimate(tickets: readonly Ticket[], known: KnownConfig = {}): Estimate {
  const stationIds = [...new Set(tickets.map((t) => t.station))].sort();
  const prepMs = new Map<string, number>();
  const items: Estimate["items"] = [];
  const stations = new Map<string, StationParams>();
  const out: StationEstimate[] = [];
  for (const id of stationIds) {
    const mine = tickets.filter((t) => t.station === id);
    const ready = mine.filter((t) => t.readyAt !== undefined);
    const started = ready.filter((t) => t.startedAt !== undefined);
    const startUnknown = started.length === 0;
    const startOf = (t: Ticket) => (startUnknown ? t.placedAt : (t.startedAt as number));
    const timed = startUnknown ? ready : started;
    const work = (t: Ticket) => Math.max(0, (t.readyAt as number) - startOf(t));

    for (const item of [...new Set(mine.flatMap((t) => t.items.map((i) => i.item)))].sort()) {
      const config = known.prepMs?.get(item);
      const alone = timed.filter((t) => t.items.every((i) => i.item === item)).map(work);
      const shared = timed.filter((t) => t.items.some((i) => i.item === item)).map(work);
      const [ms, from, samples]: [number, Source, number] =
        config !== undefined
          ? [config, "config", 0]
          : alone.length > 0
            ? [median(alone), "alone", alone.length]
            : [median(shared), "shared", shared.length];
      if (config !== undefined || samples > 0) {
        prepMs.set(item, ms);
        items.push({ item, station: id, prepMs: ms, from, samples });
      }
    }

    const intervals = timed.map((t): [number, number] => [startOf(t), t.readyAt as number]);
    const configStaff = known.staff?.get(id);
    const staff = configStaff ?? Math.max(1, peak(intervals));
    const fallbackPrepMs = median(timed.map(work));
    const params: StationParams = { staff, pickupMs: [], spread: [], carryMs: [], fallbackPrepMs };
    const busyAt = (at: number) => intervals.filter(([a, b]) => a <= at && at < b).length;
    const pickupMs = startUnknown
      ? []
      : mine
          .filter((t) => t.startedAt !== undefined && busyAt(t.placedAt) < staff)
          .map((t) => Math.max(0, (t.startedAt as number) - t.placedAt));
    const spread = timed.flatMap((t) => {
      const p = predictedMs(t.items, { stations, prepMs }, params);
      return p > 0 ? [work(t) / p] : [];
    });
    const carryMs = mine.flatMap((t) =>
      t.readyAt !== undefined && t.servedAt !== undefined ? [Math.max(0, t.servedAt - t.readyAt)] : [],
    );
    const full: StationParams = { ...params, pickupMs, spread, carryMs };
    stations.set(id, full);
    out.push({
      id,
      ...full,
      staffFrom: configStaff === undefined ? "log" : "config",
      tickets: mine.length,
      timed: started.length,
      ready: ready.length,
      startUnknown,
    });
  }
  return { params: { stations, prepMs }, stations: out, items };
}
