/**
 * The station model from config alone (M20): staff from stations.json, work from the catalog's `prepSeconds`, and fixed
 * spreads for pickup, work and carry. The demo seed places its orders through it, so a seeded day queues at its rush
 * (D-120's demo note, D-121); a rehearsal falls back to it when the log does not calibrate (`basis.calibrated` false).
 * Orders are kept whole here (`OrderArrival`) and cut into tickets by a routing, so a routing change can be replayed.
 */

import type { Config } from "../core/config.ts";
import type { Arrival, ModelParams, StationParams } from "./model.ts";
import type { TicketItem } from "./tickets.ts";

/** Work of an item without `prepSeconds`: two minutes. */
export const DEFAULT_PREP_MS = 120_000;
/** A free station notices a new ticket within 5 to 40 seconds. */
export const CONFIG_PICKUP_MS: readonly number[] = Array.from({ length: 8 }, (_, i) => 5_000 + i * 5_000);
/** A ticket takes 80% to 125% of its predicted work. */
export const CONFIG_SPREAD: readonly number[] = Array.from({ length: 10 }, (_, i) => 0.8 + i * 0.05);
/** Ready to handed over: half a minute to three minutes. */
export const CONFIG_CARRY_MS: readonly number[] = Array.from({ length: 6 }, (_, i) => 30_000 + i * 30_000);

/** One order as the model sees it before routing: when, and what, by item. */
export interface OrderArrival {
  orderId: string;
  placedAt: number;
  items: readonly TicketItem[];
}

/** Which station makes each item, from the routing in force (`stationByCategory`). */
export function routingOf(config: Config): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, { categoryId }] of config.items) {
    const s = config.stationByCategory.get(categoryId);
    if (s !== undefined) out.set(id, s.id);
  }
  return out;
}

/** The model's parameters from config alone; a station without `staff` has one person. */
export function configParams(config: Config): ModelParams {
  const stations = new Map<string, StationParams>(
    config.stations.map((s) => [
      s.id,
      {
        staff: s.staff ?? 1,
        pickupMs: CONFIG_PICKUP_MS,
        spread: CONFIG_SPREAD,
        carryMs: CONFIG_CARRY_MS,
        fallbackPrepMs: DEFAULT_PREP_MS,
      },
    ]),
  );
  const prepMs = new Map<string, number>();
  for (const [id, { item }] of config.items) prepMs.set(id, (item.prepSeconds ?? DEFAULT_PREP_MS / 1000) * 1000);
  return { stations, prepMs };
}

/**
 * Orders cut into tickets, one per order and station, by `route` (item → station). Quantities of an item on one order
 * add up. Fails loudly on an item no station makes.
 */
export function ticketsOf(orders: readonly OrderArrival[], route: ReadonlyMap<string, string>): Arrival[] {
  const out: Arrival[] = [];
  for (const o of orders) {
    const byStation = new Map<string, Map<string, number>>();
    for (const { item, qty } of o.items) {
      const station = route.get(item);
      if (station === undefined) {
        throw new Error(
          `ticketsOf: expected a station for item ${item} (order ${o.orderId}), found none in the routing`,
        );
      }
      const items = byStation.get(station) ?? new Map<string, number>();
      items.set(item, (items.get(item) ?? 0) + qty);
      byStation.set(station, items);
    }
    for (const [station, items] of byStation) {
      out.push({
        orderId: o.orderId,
        station,
        placedAt: o.placedAt,
        items: [...items].map(([item, qty]) => ({ item, qty })),
      });
    }
  }
  return out;
}
