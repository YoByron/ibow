/** M18: the station model is deterministic, and a day it generates from known staff and work times is estimated back. */

import { describe, expect, test } from "vitest";
import { calibrate, formatCalibration } from "../src/sim/calibrate.ts";
import { estimate, quantile } from "../src/sim/estimate.ts";
import { type Arrival, type ModelParams, prng, type StationParams, simulate } from "../src/sim/model.ts";
import { type Ticket, ticketsFromFacts } from "../src/sim/tickets.ts";

const MIN = 60_000;
const t0 = Date.UTC(2026, 11, 1, 3, 0);

/** The truth a day is generated from: two stations, known staff, known work per item, ±15% spread. */
const TRUE_PREP = new Map([
  ["tea", 60_000],
  ["coffee", 90_000],
  ["toast", 180_000],
  ["omelette", 300_000],
]);
const STATION_OF: Record<string, string> = { tea: "bar", coffee: "bar", toast: "kitchen", omelette: "kitchen" };
const TRUE_STAFF = new Map([
  ["bar", 2],
  ["kitchen", 3],
]);
const spread = Array.from({ length: 31 }, (_, i) => 0.85 + (0.3 * i) / 30);
const station = (staff: number): StationParams => ({
  staff,
  pickupMs: [0, 10_000, 20_000],
  spread,
  carryMs: [30_000, 60_000],
  fallbackPrepMs: 120_000,
});
const truth: ModelParams = {
  stations: new Map([...TRUE_STAFF].map(([id, s]) => [id, station(s)])),
  prepMs: TRUE_PREP,
};

/** A busy eight-hour day: an order every 40 s on average, most with one item, some with two. */
function arrivals(seed: number): Arrival[] {
  const rand = prng(seed);
  const out: Arrival[] = [];
  const names = [...TRUE_PREP.keys()];
  let at = t0;
  for (let i = 0; at < t0 + 8 * 60 * MIN; i++) {
    at += Math.floor(-Math.log(1 - rand()) * 40_000);
    const picks =
      rand() < 0.8 ? [names[Math.floor(rand() * 4)]] : [names[Math.floor(rand() * 4)], names[Math.floor(rand() * 4)]];
    const byStation = new Map<string, string[]>();
    for (const p of picks as string[])
      byStation.set(STATION_OF[p] as string, [...(byStation.get(STATION_OF[p] as string) ?? []), p]);
    for (const [s, items] of byStation) {
      out.push({
        orderId: `o${i}`,
        station: s,
        placedAt: at,
        items: [...new Set(items)].map((item) => ({ item, qty: 1 })),
      });
    }
  }
  return out;
}

const asTickets = (day: ReturnType<typeof simulate>): Ticket[] =>
  day.tickets.map(({ orderId, station: s, placedAt, items, startedAt, readyAt, servedAt }) => ({
    orderId,
    station: s,
    placedAt,
    items: [...items],
    startedAt,
    readyAt,
    servedAt,
  }));

describe("station model", () => {
  test("the same arrivals, parameters and seed give the same day; another seed another day", () => {
    const a = arrivals(7);
    expect(simulate(a, truth, 3)).toEqual(simulate(a, truth, 3));
    expect(simulate(a, truth, 4).tickets).not.toEqual(simulate(a, truth, 3).tickets);
  });

  test("a person works one ticket at a time, in turn, and the queue is never negative", () => {
    const day = simulate(arrivals(11), truth, 1);
    for (const [s, staff] of TRUE_STAFF) {
      const mine = day.tickets.filter((t) => t.station === s);
      for (const t of mine) {
        expect(t.startedAt).toBeGreaterThanOrEqual(t.placedAt);
        expect(t.readyAt).toBeGreaterThan(t.startedAt);
        expect(t.servedAt).toBeGreaterThanOrEqual(t.readyAt);
        const atOnce = mine.filter((u) => u.startedAt <= t.startedAt && t.startedAt < u.readyAt).length;
        expect(atOnce).toBeLessThanOrEqual(staff);
      }
      const q = day.queue.get(s) ?? [];
      expect(q.every((p) => p.n >= 0)).toBe(true);
      expect(q.at(-1)?.n).toBe(0);
      expect(Math.max(...q.map((p) => p.n))).toBeGreaterThan(0);
    }
  });

  test("a day generated from known staff and work times is estimated back within 10%", () => {
    const day = simulate(arrivals(21), truth, 5);
    const est = estimate(asTickets(day));
    for (const [s, staff] of TRUE_STAFF) {
      const got = est.stations.find((x) => x.id === s)?.staff as number;
      expect(Math.abs(got - staff) / staff, `staff of ${s}: ${got}`).toBeLessThanOrEqual(0.1);
    }
    for (const [item, ms] of TRUE_PREP) {
      const got = est.items.find((x) => x.item === item);
      expect(got?.from).toBe("alone");
      expect(Math.abs((got?.prepMs as number) - ms) / ms, `${item}: ${got?.prepMs}`).toBeLessThanOrEqual(0.1);
    }
  });

  test("calibrating a generated day reproduces its p50 and p90 order-to-ready within 20%", () => {
    const tickets = asTickets(simulate(arrivals(33), truth, 9));
    const c = calibrate(tickets, {}, 2);
    console.log(formatCalibration("a generated day", c));
    for (const s of c.stations) {
      expect(s.verdict, JSON.stringify(s)).toBe("within");
      expect(s.real.p90).toBeGreaterThan(s.real.p50);
    }
    expect(c.within).toBe(true);
  });

  test("config wins over the log: staff and prepSeconds given are used as they are", () => {
    const tickets = asTickets(simulate(arrivals(21), truth, 5));
    const est = estimate(tickets, { staff: new Map([["bar", 7]]), prepMs: new Map([["tea", 42_000]]) });
    expect(est.stations.find((s) => s.id === "bar")).toMatchObject({ staff: 7, staffFrom: "config" });
    expect(est.items.find((i) => i.item === "tea")).toMatchObject({ prepMs: 42_000, from: "config" });
  });

  test("a day without start times is still estimated, from placing, and says so", () => {
    const tickets = asTickets(simulate(arrivals(21), truth, 5)).map(({ startedAt: _s, ...t }) => t);
    const c = calibrate(tickets);
    expect(c.stations.every((s) => s.startUnknown)).toBe(true);
    expect(quantile([3, 1, 2], 0.5)).toBe(2);
  });

  test("tickets from the log: one per order and station, ready only when every line is, take-backs undone", () => {
    const at = t0;
    const tickets = ticketsFromFacts([
      {
        at,
        kind: "order.placed",
        orderId: "a",
        data: {
          lines: [
            { item: "tea", qty: 2, station: "bar" },
            { item: "toast", qty: 1, station: "kitchen" },
            { item: "coffee", qty: 1, station: "bar" },
          ],
        },
      },
      { at: at + 10, kind: "line.started", orderId: "a", line: 0 },
      { at: at + 20, kind: "line.started", orderId: "a", line: 2 },
      { at: at + 50, kind: "line.ready", orderId: "a", line: 0 },
      { at: at + 60, kind: "line.ready", orderId: "a", line: 2 },
      { at: at + 70, kind: "line.unready", orderId: "a", line: 2 },
      { at: at + 90, kind: "line.ready", orderId: "a", line: 2 },
      { at: at + 95, kind: "line.added", orderId: "a", line: 3, item: "toast", station: "kitchen", qty: 1 },
      { at: at + 99, kind: "line.ready", orderId: "a", line: 1 },
    ]);
    expect(tickets).toEqual([
      {
        orderId: "a",
        station: "bar",
        placedAt: at,
        items: [
          { item: "tea", qty: 2 },
          { item: "coffee", qty: 1 },
        ],
        startedAt: at + 10,
        readyAt: at + 90,
      },
      {
        orderId: "a",
        station: "kitchen",
        placedAt: at,
        items: [
          { item: "toast", qty: 1 },
          { item: "toast", qty: 1 },
        ],
      },
    ]);
  });
});
