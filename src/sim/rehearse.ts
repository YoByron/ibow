/**
 * Rehearsal (D-122): before the owner sees a proposal, its change is replayed in the station model over the last days of
 * the operational log, as it is and with the change, over a few seeds, and the forecast is stored with it. The model is
 * calibrated on those same days (`estimate`, `calibrate`); when they don't calibrate within tolerance it falls back to
 * config alone and says so (`basis.calibrated` false). Only levers that move work are rehearsed: routing (a category to
 * another station), availability (an item off removes its demand) and count (a day's units capped). Waits are a
 * customer's: an order is ready when its last part is. Throughput is units made, so a change that sells less never
 * reads as no worse. Bounded: at most `REHEARSAL_DAYS` days, `MAX_TICKETS` tickets and `REHEARSAL_SEEDS` seeds.
 */

import type { Config } from "../core/config.ts";
import type { Forecast, Measured, Rehearsal, WaitFigures } from "../core/forecast.ts";
import type { Change } from "../core/levers.ts";
import { calibrate } from "./calibrate.ts";
import { configParams, type OrderArrival, routingOf, ticketsOf } from "./config-model.ts";
import { median, quantile } from "./estimate.ts";
import { type ModelParams, simulate } from "./model.ts";
import type { Ticket, TicketItem } from "./tickets.ts";
import { knownFrom } from "./twin.ts";

/** Days of the log a rehearsal calibrates on and replays: the last ones with orders. */
export const REHEARSAL_DAYS = 3;
/** How far back from yesterday it looks for them. */
export const LOOKBACK_DAYS = 7;
/** One model run per seed, before and after. */
export const REHEARSAL_SEEDS: readonly number[] = [1, 2, 3];
/** Tickets replayed at most, newest days first: a 300-order day is about 450. */
export const MAX_TICKETS = 1_500;

/** An order of the log, whole, with the business day it was placed on. */
export interface LogOrder extends OrderArrival {
  day: string;
}

/** What a rehearsal runs on: the log's orders, the model calibrated on them, and the routing and items in force. */
export interface TwinBasis {
  days: string[];
  tickets: number;
  calibrated: boolean;
  orders: LogOrder[];
  params: ModelParams;
  route: ReadonlyMap<string, string>;
  /** Item → category, for a routing change. */
  categoryOf: ReadonlyMap<string, string>;
}

/** One business day of the log, as tickets. */
export interface LogDay {
  day: string;
  tickets: readonly Ticket[];
}

/**
 * The basis from the log's last days (oldest first in `days`), capped at `MAX_TICKETS`; a reason when there is nothing to
 * rehearse on. Parameters come from the calibration when it is within tolerance, else from config alone; a station
 * the log never saw (a new one) takes its config figures either way.
 */
export function basisOf(days: readonly LogDay[], config: Config): TwinBasis | { reason: string } {
  const kept: LogDay[] = [];
  let n = 0;
  for (const d of [...days].filter((x) => x.tickets.length > 0).reverse()) {
    if (kept.length >= REHEARSAL_DAYS || (kept.length > 0 && n + d.tickets.length > MAX_TICKETS)) break;
    kept.unshift({ day: d.day, tickets: d.tickets.slice(0, MAX_TICKETS) });
    n += Math.min(d.tickets.length, MAX_TICKETS);
  }
  if (kept.length === 0) {
    return { reason: `no orders in the operational log over the last ${LOOKBACK_DAYS} days to rehearse on` };
  }
  const tickets = kept.flatMap((d) => d.tickets);
  const cal = calibrate(tickets, knownFrom(config), 1);
  const fallback = configParams(config);
  const params: ModelParams = cal.within
    ? {
        stations: new Map([...fallback.stations, ...cal.estimate.params.stations]),
        prepMs: new Map([...fallback.prepMs, ...cal.estimate.params.prepMs]),
      }
    : fallback;
  const orders: LogOrder[] = [];
  for (const d of kept) {
    const byOrder = new Map<string, LogOrder>();
    for (const t of d.tickets) {
      const o = byOrder.get(t.orderId) ?? { orderId: t.orderId, placedAt: t.placedAt, items: [], day: d.day };
      byOrder.set(t.orderId, { ...o, items: [...o.items, ...t.items] });
    }
    orders.push(...byOrder.values());
  }
  const route = routingOf(config);
  // Items the log has that the menu no longer does are left out of the replay: no station makes them now.
  const known = orders
    .map((o) => ({ ...o, items: o.items.filter((i) => route.has(i.item)) }))
    .filter((o) => o.items.length > 0);
  const categoryOf = new Map([...config.items].map(([id, { categoryId }]) => [id, categoryId]));
  return {
    days: kept.map((d) => d.day),
    tickets: tickets.length,
    calibrated: cal.within,
    orders: known,
    params,
    route,
    categoryOf,
  };
}

/** Orders to wait figures: each order ready when its last part is; throughput the units of the orders made ready. */
export function waitFigures(
  orders: readonly { placedAt: number; readyAt?: number | undefined; units: number }[],
): WaitFigures {
  const ready = orders.filter((o) => o.readyAt !== undefined);
  const waits = ready.map((o) => (o.readyAt as number) - o.placedAt);
  return {
    p50Ms: Math.round(quantile(waits, 0.5)),
    p90Ms: Math.round(quantile(waits, 0.9)),
    throughput: ready.reduce((n, o) => n + o.units, 0),
  };
}

/** Tickets (real or simulated) grouped into orders: ready only when every part is. */
export function ordersOfTickets(
  tickets: readonly { orderId: string; placedAt: number; readyAt?: number | undefined; items: readonly TicketItem[] }[],
): { placedAt: number; readyAt?: number; units: number }[] {
  const by = new Map<string, { placedAt: number; readyAt?: number; units: number; open: boolean }>();
  for (const t of tickets) {
    const o = by.get(t.orderId) ?? { placedAt: t.placedAt, units: 0, open: false };
    o.units += t.items.reduce((n, i) => n + i.qty, 0);
    if (t.readyAt === undefined) o.open = true;
    else o.readyAt = Math.max(o.readyAt ?? 0, t.readyAt);
    by.set(t.orderId, o);
  }
  return [...by.values()].map(({ open, readyAt, ...o }) => (open || readyAt === undefined ? o : { ...o, readyAt }));
}

/** What the log shows over some days: the `measured` of an approved proposal. */
export function measuredOver(days: readonly LogDay[]): Measured {
  return { days: days.map((d) => d.day), ...waitFigures(days.flatMap((d) => ordersOfTickets(d.tickets))) };
}

/** How far the forecast was off: |predicted p90 − measured p90| / measured p90 (0 when both are 0). */
export function forecastError(forecast: Forecast, measured: Measured): number {
  const real = measured.p90Ms;
  return real === 0 ? (forecast.after.p90Ms === 0 ? 0 : 1) : Math.abs(forecast.after.p90Ms - real) / real;
}

/** Why a lever isn't rehearsed, or how it changes the orders and the routing. */
function applied(
  change: Change,
  basis: TwinBasis,
): { orders: LogOrder[]; route: ReadonlyMap<string, string> } | { reason: string } {
  switch (change.lever) {
    case "flag":
      return { reason: "a switch changes no station's work in the model, so it is not rehearsed" };
    case "sections":
      return { reason: "the table layout changes who carries orders, not how they are made, so it is not rehearsed" };
    case "routing": {
      const route = new Map(basis.route);
      for (const [item, cat] of basis.categoryOf) if (cat === change.target) route.set(item, change.to as string);
      return { orders: basis.orders, route };
    }
    case "availability":
      if (change.to !== false) {
        return { reason: "putting an item back adds demand the log has no record of, so it is not rehearsed" };
      }
      return { orders: without(basis.orders, change.target, () => 0), route: basis.route };
    case "count": {
      if (change.to === null) {
        return { reason: "lifting a limit adds demand the log has no record of, so it is not rehearsed" };
      }
      const cap = change.to as number;
      const left = new Map<string, number>();
      // Each day, the first `cap` units are sold, in the order they were placed; later ones go unsold.
      return {
        orders: without(basis.orders, change.target, (o, qty) => {
          const have = left.get(o.day) ?? cap;
          const sold = Math.min(have, qty);
          left.set(o.day, have - sold);
          return sold;
        }),
        route: basis.route,
      };
    }
  }
}

/** The orders with `item`'s quantity on each set by `keep` (in placed order); orders left empty drop out. */
function without(orders: readonly LogOrder[], item: string, keep: (o: LogOrder, qty: number) => number): LogOrder[] {
  return [...orders]
    .sort((a, b) => a.placedAt - b.placedAt)
    .map((o) => ({
      ...o,
      items: o.items.flatMap((i) => {
        if (i.item !== item) return [i];
        const qty = keep(o, i.qty);
        return qty > 0 ? [{ item, qty }] : [];
      }),
    }))
    .filter((o) => o.items.length > 0);
}

/** Each seed's run of the model on some arrivals: business figures and each station's ticket p90. */
function runs(arrivals: ReturnType<typeof ticketsOf>, params: ModelParams, seeds: readonly number[]) {
  const figures: WaitFigures[] = [];
  const stations = new Map<string, number[]>();
  for (const seed of seeds) {
    const day = simulate(arrivals, params, seed);
    figures.push(waitFigures(ordersOfTickets(day.tickets)));
    const waits = new Map<string, number[]>();
    for (const t of day.tickets) {
      const w = waits.get(t.station) ?? [];
      w.push(t.readyAt - t.placedAt);
      waits.set(t.station, w);
    }
    for (const [s, w] of waits) {
      const p = stations.get(s) ?? [];
      p.push(quantile(w, 0.9));
      stations.set(s, p);
    }
  }
  return { figures, stations };
}

const medianFigures = (rs: readonly WaitFigures[]): WaitFigures => ({
  p50Ms: Math.round(median(rs.map((r) => r.p50Ms))),
  p90Ms: Math.round(median(rs.map((r) => r.p90Ms))),
  throughput: Math.round(median(rs.map((r) => r.throughput))),
});

/**
 * Rehearses changes over one basis: each seed runs the model on the orders as they are (once, shared by every change)
 * and with each change, and a forecast is the medians over the runs, with the range of the after-p90. A lever that
 * moves no work, or a change whose demand the log can't know, gets `rehearsed: false` with why.
 */
export function rehearseMany(
  changes: readonly Change[],
  basis: TwinBasis | { reason: string },
  seeds: readonly number[] = REHEARSAL_SEEDS,
): Rehearsal[] {
  if ("reason" in basis) return changes.map(() => ({ rehearsed: false, reason: basis.reason }));
  let before: ReturnType<typeof runs> | undefined;
  return changes.map((change): Rehearsal => {
    const next = applied(change, basis);
    if ("reason" in next) return { rehearsed: false, reason: next.reason };
    before ??= runs(ticketsOf(basis.orders, basis.route), basis.params, seeds);
    const after = runs(ticketsOf(next.orders, next.route), basis.params, seeds);
    let station: string | undefined;
    let most = 0;
    for (const s of [...new Set([...before.stations.keys(), ...after.stations.keys()])].sort()) {
      const moved = Math.abs(median(after.stations.get(s) ?? [0]) - median(before.stations.get(s) ?? [0]));
      if (moved > most) [station, most] = [s, moved];
    }
    const p90s = after.figures.map((r) => r.p90Ms);
    const forecast: Forecast = {
      basis: { days: basis.days, tickets: basis.tickets, calibrated: basis.calibrated },
      seeds: [...seeds],
      ...(station === undefined ? {} : { station }),
      before: medianFigures(before.figures),
      after: medianFigures(after.figures),
      p90RangeMs: [Math.min(...p90s), Math.max(...p90s)],
    };
    return { rehearsed: true, forecast };
  });
}

/** Rehearses one change (`rehearseMany` of one). */
export function rehearse(
  change: Change,
  basis: TwinBasis | { reason: string },
  seeds: readonly number[] = REHEARSAL_SEEDS,
): Rehearsal {
  return rehearseMany([change], basis, seeds)[0] as Rehearsal;
}
