/**
 * The station model (D-110): a seeded discrete-event simulation of a day. Each station is a first-come, first-served
 * queue served by `staff` people. A ticket can be picked up a short while after it is placed (`pickupMs`, the time a
 * free station still takes to notice and start it); it then waits for a free person, takes its work time, and is
 * handed over after a carry time. A ticket's work time is its slowest item's (several things on one ticket are made
 * side by side) times a spread drawn from the day it was calibrated on. Stations do not share people.
 * The same arrivals, parameters and seed always give the same day.
 */

import type { Ticket, TicketItem } from "./tickets.ts";

export interface StationParams {
  staff: number;
  /** Samples of placed-to-start time when someone was free, in ms; drawn from at random. */
  pickupMs: readonly number[];
  /** Samples of real work over predicted work; drawn from at random. Empty: work is exactly as predicted. */
  spread: readonly number[];
  /** Samples of ready-to-handed-over time, in ms. */
  carryMs: readonly number[];
  /** Work time of an item this station has no figure for, in ms. */
  fallbackPrepMs: number;
}

export interface ModelParams {
  stations: ReadonlyMap<string, StationParams>;
  /** Work time of one item, in ms. */
  prepMs: ReadonlyMap<string, number>;
}

export interface Arrival {
  orderId: string;
  station: string;
  placedAt: number;
  items: readonly TicketItem[];
}

export interface SimTicket extends Arrival {
  startedAt: number;
  readyAt: number;
  servedAt: number;
}

export interface SimDay {
  tickets: SimTicket[];
  /** Per station, how many tickets wait for a person, as a step series: from `at` on, `n` wait. */
  queue: Map<string, { at: number; n: number }[]>;
}

/** mulberry32, as the rush generator and demo seed use: small and identical on every platform. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The work a ticket is predicted to take, before the spread: its slowest item. */
export function predictedMs(items: readonly TicketItem[], params: ModelParams, station: StationParams): number {
  return Math.max(0, ...items.map((i) => params.prepMs.get(i.item) ?? station.fallbackPrepMs));
}

/** The tickets of a day as arrivals for the model. */
export const arrivalsOf = (tickets: readonly Ticket[]): Arrival[] =>
  tickets.map(({ orderId, station, placedAt, items }) => ({ orderId, station, placedAt, items }));

export function simulate(arrivals: readonly Arrival[], params: ModelParams, seed: number): SimDay {
  const rand = prng(seed);
  const draw = (xs: readonly number[], none: number) =>
    xs.length === 0 ? none : (xs[Math.floor(rand() * xs.length)] as number);
  const sorted = [...arrivals].sort(
    (a, b) => a.placedAt - b.placedAt || a.orderId.localeCompare(b.orderId) || a.station.localeCompare(b.station),
  );
  // Every random draw happens here, in one fixed order, so a station's result never depends on another's.
  const drawn = sorted.map((a) => {
    const s = params.stations.get(a.station);
    if (s === undefined) {
      throw new Error(`simulate: expected parameters for station ${a.station}, found none (order ${a.orderId})`);
    }
    return {
      a,
      s,
      eligible: a.placedAt + draw(s.pickupMs, 0),
      work: predictedMs(a.items, params, s) * draw(s.spread, 1),
      carry: draw(s.carryMs, 0),
    };
  });
  const tickets: SimTicket[] = [];
  const queue = new Map<string, { at: number; n: number }[]>();
  for (const station of new Set(drawn.map((d) => d.a.station))) {
    const mine = drawn.filter((d) => d.a.station === station).sort((x, y) => x.eligible - y.eligible);
    const s = mine[0]?.s as StationParams;
    const free = Array.from({ length: Math.max(1, s.staff) }, () => Number.NEGATIVE_INFINITY);
    const changes: { at: number; d: number }[] = [];
    for (const d of mine) {
      // The person free soonest takes the next ticket in line.
      let k = 0;
      for (let i = 1; i < free.length; i++) if ((free[i] as number) < (free[k] as number)) k = i;
      const startedAt = Math.max(d.eligible, free[k] as number);
      const readyAt = startedAt + d.work;
      free[k] = readyAt;
      changes.push({ at: d.eligible, d: 1 }, { at: startedAt, d: -1 });
      tickets.push({ ...d.a, startedAt, readyAt, servedAt: readyAt + d.carry });
    }
    changes.sort((x, y) => x.at - y.at || y.d - x.d);
    const series: { at: number; n: number }[] = [];
    let n = 0;
    for (const c of changes) {
      n += c.d;
      if (series.at(-1)?.at === c.at) (series.at(-1) as { n: number }).n = n;
      else series.push({ at: c.at, n });
    }
    queue.set(station, series);
  }
  tickets.sort((a, b) => a.placedAt - b.placedAt || a.orderId.localeCompare(b.orderId));
  return { tickets, queue };
}
