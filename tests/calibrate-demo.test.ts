/**
 * M20 checkpoint (D-121): a seeded demo day places its orders through the station model, so its started, ready and served
 * times come from queueing, and calibrating it is a real test: off by more than nothing, within 20%, with a queue at the
 * rush. (Before M20 the seed drew ready times of 2 to 4 minutes regardless of load and calibrated at 0% by construction.)
 */

import { describe, expect, test } from "vitest";
import { addDays } from "../src/core/calendar.ts";
import { localTime } from "../src/core/insights.ts";
import { instantOn } from "../src/demo/clock.ts";
import { type DemoRush, seedDemo, topUpDemo } from "../src/demo/seed.ts";
import { formatCalibration } from "../src/sim/calibrate.ts";
import { type Ticket, ticketsFromFacts } from "../src/sim/tickets.ts";
import { calibrateDay } from "../src/sim/twin.ts";
import { openStore } from "../src/store/node.ts";
import { loadSample, readSample } from "./support/samples.ts";

/** The most tickets ever placed at a station and not yet started: the queue the day shows. */
function longestQueue(tickets: readonly Ticket[], station: string): number {
  const edges = tickets
    .filter((t) => t.station === station && t.startedAt !== undefined)
    .flatMap((t): [number, number][] => [
      [t.placedAt, 1],
      [t.startedAt as number, -1],
    ])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let n = 0;
  let most = 0;
  for (const [, d] of edges) {
    n += d;
    most = Math.max(most, n);
  }
  return most;
}

describe("calibrating a seeded demo day", { timeout: 120_000 }, () => {
  test.each(["tea-house", "garden-cafe"])(
    "%s: simulated p50 and p90 order-to-ready within 20% of the day, not 0%, and the rush queues",
    (sample) => {
      const config = loadSample(sample);
      const rush = readSample(sample, "rush.json") as DemoRush;
      const zone = config.business.timeZone;
      const now = instantOn(zone, Date.UTC(2026, 11, 2, 12), 8, 0);
      const store = openStore(":memory:");
      store.useTimeZone(zone);
      seedDemo(store, { config, rush, now, upi: false, pastDays: 1 });
      const day = addDays(localTime(now, zone).day, -1);
      const c = calibrateDay(store, config, day, 1);
      console.log(formatCalibration(`${sample} ${day}`, c));
      const tickets = ticketsFromFacts(store.oplogDay(day));
      for (const s of c.stations) {
        // Every station's tickets carry a start now, so work is measured from it, never from placing.
        expect(s.startUnknown, s.id).toBe(false);
        expect(s.staffFrom, s.id).toBe("config");
        console.log(`  ${s.id}: longest queue ${longestQueue(tickets, s.id)} tickets`);
      }
      const judged = c.stations.filter((x) => x.verdict !== "too few");
      expect(judged.length).toBeGreaterThan(0);
      for (const s of judged) {
        expect(s.error.p50, s.id).toBeLessThanOrEqual(0.2);
        expect(s.error.p90, s.id).toBeLessThanOrEqual(0.2);
      }
      expect(c.within).toBe(true);
      // Real, not by construction: some quantile is off by more than nothing.
      expect(Math.max(...judged.flatMap((s) => [s.error.p50, s.error.p90]))).toBeGreaterThan(0);
      // The rush queues: at some station several tickets waited for a free person at once.
      expect(Math.max(...c.stations.map((s) => longestQueue(tickets, s.id)))).toBeGreaterThanOrEqual(3);
      // The same day and seed give the same report.
      expect(calibrateDay(store, config, day, 1).stations).toEqual(c.stations);
      expect(() => calibrateDay(store, config, "2020-01-01")).toThrow(/expected orders .* on 2020-01-01, found none/);
      store.close();
    },
  );

  test("a top-up places the same queued times a fresh seed would have", () => {
    const config = loadSample("tea-house");
    const rush = readSample("tea-house", "rush.json") as DemoRush;
    const zone = config.business.timeZone;
    const morning = instantOn(zone, Date.UTC(2026, 11, 2, 12), 12, 0);
    const evening = instantOn(zone, Date.UTC(2026, 11, 2, 12), 21, 0);
    const day = localTime(morning, zone).day;
    const fresh = openStore(":memory:");
    fresh.useTimeZone(zone);
    seedDemo(fresh, { config, rush, now: evening, upi: false, pastDays: 0 });
    const topped = openStore(":memory:");
    topped.useTimeZone(zone);
    seedDemo(topped, { config, rush, now: morning, upi: false, pastDays: 0 });
    topUpDemo(topped, { config, rush, now: evening, upi: false });
    // Orders collected well before noon in both: the same start and ready times at every station.
    const early = (s: typeof fresh) =>
      ticketsFromFacts(s.oplogDay(day))
        .filter((t) => t.servedAt !== undefined && t.placedAt < morning - 60 * 60_000)
        .map((t) => [t.placedAt, t.station, t.startedAt, t.readyAt]);
    expect(early(topped).length).toBeGreaterThan(20);
    expect(early(topped)).toEqual(early(fresh));
    fresh.close();
    topped.close();
  });
});
