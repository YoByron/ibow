/**
 * M20 (D-122): a change is rehearsed in the station model calibrated on the last days of the log, as it is and with the
 * change, over a few seeds. Routing, availability and count are rehearsed; a switch or a layout says why not; a log that
 * does not calibrate falls back to config alone and says so; what an approved change did is measured from the log.
 */

import { beforeAll, describe, expect, test } from "vitest";
import { type Config, loadConfig } from "../src/core/config.ts";
import type { Forecast } from "../src/core/forecast.ts";
import { localTime } from "../src/core/insights.ts";
import type { Change } from "../src/core/levers.ts";
import { instantOn } from "../src/demo/clock.ts";
import { type DemoRush, seedDemo } from "../src/demo/seed.ts";
import { candidates, MAX_CANDIDATES, proposeFrom } from "../src/sim/propose.ts";
import {
  basisOf,
  forecastError,
  MAX_TICKETS,
  measuredOver,
  ordersOfTickets,
  REHEARSAL_DAYS,
  REHEARSAL_SEEDS,
  rehearse,
  rehearseMany,
  type TwinBasis,
  waitFigures,
} from "../src/sim/rehearse.ts";
import { logDays } from "../src/sim/twin.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { loadSample, readSample, sampleRaw } from "./support/samples.ts";

const config = loadSample("tea-house");
const zone = config.business.timeZone;
const now = instantOn(zone, Date.UTC(2026, 11, 5, 12), 8, 0);
const today = localTime(now, zone).day;
let store: Store;
let basis: TwinBasis;

beforeAll(() => {
  store = openStore(":memory:");
  store.useTimeZone(zone);
  seedDemo(store, { config, rush: readSample("tea-house", "rush.json") as DemoRush, now, upi: false, pastDays: 4 });
  const b = basisOf(logDays(store, today), config);
  if ("reason" in b) throw new Error(b.reason);
  basis = b;
}, 120_000);

const forecastOf = (change: Change, b: TwinBasis | { reason: string } = basis): Forecast => {
  const r = rehearse(change, b);
  if (!r.rehearsed) throw new Error(`expected a rehearsal, found ${r.reason}`);
  return r.forecast;
};

describe("the basis", () => {
  test("the last days of the log with orders, calibrated within tolerance, oldest first", () => {
    expect(basis.days).toHaveLength(REHEARSAL_DAYS);
    expect([...basis.days].sort()).toEqual(basis.days);
    expect((basis.days.at(-1) as string) < today).toBe(true);
    expect(basis.calibrated).toBe(true);
    expect(basis.tickets).toBeGreaterThan(600);
    expect(basis.tickets).toBeLessThanOrEqual(MAX_TICKETS);
  });

  test("no orders in the log: nothing to rehearse on, and the reason says so", () => {
    const empty = openStore(":memory:");
    const r = rehearse({ lever: "routing", target: "mocktails", to: "tea" }, basisOf(logDays(empty, today), config));
    expect(r).toEqual({ rehearsed: false, reason: expect.stringMatching(/no orders in the operational log/) });
    empty.close();
  });

  test("a log that does not calibrate falls back to config alone, and the forecast says calibrated false", () => {
    // stations.json says the kitchen has one person; the log shows three working at once, so the model can't reproduce it.
    const raw = sampleRaw("tea-house");
    const stations = (raw.stations as { id: string; staff?: number }[]).map((s) =>
      s.id === "kitchen" ? { ...s, staff: 1 } : s,
    );
    const wrong: Config = loadConfig({ ...raw, stations });
    const b = basisOf(logDays(store, today), wrong);
    if ("reason" in b) throw new Error(b.reason);
    expect(b.calibrated).toBe(false);
    expect(b.params.stations.get("kitchen")?.staff).toBe(1);
    expect(forecastOf({ lever: "routing", target: "mocktails", to: "tea" }, b).basis.calibrated).toBe(false);
  });
});

describe("rehearsing a change", () => {
  test("routing: drinks moved off the busy kitchen, seeded and repeatable, with the range of the after-p90", () => {
    const change: Change = { lever: "routing", target: "mocktails", to: "tea" };
    const f = forecastOf(change);
    console.log("mocktails to tea:", JSON.stringify(f));
    expect(f.seeds).toEqual([...REHEARSAL_SEEDS]);
    expect(f.basis).toEqual({ days: basis.days, tickets: basis.tickets, calibrated: true });
    expect(f.before.p90Ms).toBeGreaterThan(f.before.p50Ms);
    // Moving work changes where it waits, not how much is made.
    expect(f.after.throughput).toBe(f.before.throughput);
    expect(f.p90RangeMs[0]).toBeLessThanOrEqual(f.after.p90Ms);
    expect(f.p90RangeMs[1]).toBeGreaterThanOrEqual(f.after.p90Ms);
    expect(["kitchen", "tea"]).toContain(f.station);
    expect(forecastOf(change)).toEqual(f);
  });

  test("routing the busiest category onto the one-person tea station makes waits worse", () => {
    const f = forecastOf({ lever: "routing", target: "snacks", to: "tea" });
    expect(f.after.p90Ms).toBeGreaterThan(f.before.p90Ms);
  });

  test("availability off removes the item's demand: shorter waits, but less made", () => {
    const f = forecastOf({ lever: "availability", target: "veg-momos-sf", to: false });
    expect(f.after.throughput).toBeLessThan(f.before.throughput);
    expect(f.after.p90Ms).toBeLessThanOrEqual(f.before.p90Ms);
  });

  test("a count caps a day's units in the order they were placed; no limit adds demand the log can't know", () => {
    const capped = forecastOf({ lever: "count", target: "house-special-chai", to: 5 });
    expect(capped.after.throughput).toBeLessThan(capped.before.throughput);
    const big = forecastOf({ lever: "count", target: "house-special-chai", to: 100_000 });
    expect(big.after).toEqual(big.before);
    expect(rehearse({ lever: "count", target: "house-special-chai", to: null }, basis)).toEqual({
      rehearsed: false,
      reason: expect.stringMatching(/no record of/),
    });
    expect(rehearse({ lever: "availability", target: "masala-soda", to: true }, basis).rehearsed).toBe(false);
  });

  test("a switch and a layout move no work: not rehearsed, with why", () => {
    expect(rehearse({ lever: "flag", target: "ops.messages", to: true }, basis)).toEqual({
      rehearsed: false,
      reason: expect.stringMatching(/switch changes no station's work/),
    });
    expect(rehearse({ lever: "sections", target: "layout", to: [] }, basis)).toEqual({
      rehearsed: false,
      reason: expect.stringMatching(/layout/),
    });
  });

  test("many changes share one run of the business as it is", () => {
    const changes: Change[] = [
      { lever: "routing", target: "mocktails", to: "tea" },
      { lever: "flag", target: "ops.messages", to: true },
      { lever: "routing", target: "soda", to: "tea" },
    ];
    const [a, b, c] = rehearseMany(changes, basis);
    expect(a).toEqual(rehearse(changes[0] as Change, basis));
    expect(b?.rehearsed).toBe(false);
    expect(c?.rehearsed && a?.rehearsed && c.forecast.before).toEqual(a?.rehearsed && a.forecast.before);
  });

  test("cost: a rehearsal of a 300-order day's three days stays within a few milliseconds on Node", () => {
    const change: Change = { lever: "routing", target: "mocktails", to: "tea" };
    rehearse(change, basis);
    const runs = 10;
    const t = performance.now();
    for (let i = 0; i < runs; i++) rehearse(change, basis);
    const ms = (performance.now() - t) / runs;
    console.log(
      `rehearsal on Node: ${ms.toFixed(1)} ms over ${basis.tickets} tickets, ${REHEARSAL_SEEDS.length} seeds`,
    );
    // A ceiling generous for a loaded machine; the measured figure is in D-122.
    expect(ms).toBeLessThan(500);
  });
});

describe("measuring", () => {
  test("an order is ready when its last part is; throughput is the units of the orders made ready", () => {
    const orders = ordersOfTickets([
      { orderId: "a", placedAt: 0, readyAt: 60_000, items: [{ item: "x", qty: 2 }] },
      { orderId: "a", placedAt: 0, readyAt: 180_000, items: [{ item: "y", qty: 1 }] },
      { orderId: "b", placedAt: 0, readyAt: 120_000, items: [{ item: "x", qty: 1 }] },
      { orderId: "c", placedAt: 0, items: [{ item: "x", qty: 4 }] },
    ]);
    expect(waitFigures(orders)).toEqual({ p50Ms: 120_000, p90Ms: 180_000, throughput: 4 });
  });

  test("measured over days of the log, and the forecast's error derived from it", () => {
    const days = logDays(store, today);
    const m = measuredOver(days);
    expect(m.days).toEqual(days.map((d) => d.day));
    expect(m.throughput).toBeGreaterThan(0);
    const f = forecastOf({ lever: "routing", target: "mocktails", to: "tea" });
    expect(forecastError({ ...f, after: { ...f.after, p90Ms: m.p90Ms } }, m)).toBe(0);
    expect(forecastError({ ...f, after: { ...f.after, p90Ms: m.p90Ms * 1.1 } }, m)).toBeCloseTo(0.1, 5);
    // The model reproduces the days it was calibrated on: its "as it is" p90 is near what the log measured.
    console.log(`as it is: forecast p90 ${f.before.p90Ms} ms, measured ${m.p90Ms} ms`);
    expect(forecastError({ ...f, after: f.before }, m)).toBeLessThan(0.2);
  });
});

describe("the twin's candidates (D-123)", () => {
  test("bounded, never leaving a station with nothing to make, items only at the busiest station", () => {
    const cs = candidates(config, basis);
    expect(cs.length).toBeGreaterThan(0);
    expect(cs.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    // The tea counter makes one category: it is never routed away.
    expect(cs.some((c) => c.lever === "routing" && c.target === "tea-coffee")).toBe(false);
    const items = cs.filter((x) => x.lever !== "routing");
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(items.map((c) => basis.route.get(c.target))).size).toBe(1);
    // Taking an item off or capping it makes less, so it never passes the margin.
    const run = proposeFrom(config, basis);
    if (run.pick !== undefined) expect(run.pick.change.lever).toBe("routing");
    expect(run.text.length).toBeGreaterThan(0);
  });
});
