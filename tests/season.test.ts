/**
 * M20 (D-120, D-124): generated scenarios with one hidden bottleneck, run three ways over the same days and seeds, scored
 * against the mark fixed in advance. The committed reports are checked against the mark's own
 * arithmetic, not re-run here: docs/twin/season-build.json (seeds 1 to 20, built on) and docs/twin/season.json (seeds
 * 1000 to 1019, held out, scored once by the lead at review and published; D-128). No test runs a held-out seed.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/core/config.ts";
import type { SeasonReport } from "../src/core/forecast.ts";
import type { DemoRush } from "../src/demo/seed.ts";
import {
  baselineChange,
  formatSeason,
  LOG_DAYS,
  logOf,
  PASS_P90_CHANGE,
  type Scenario,
  scenario,
  season,
} from "../src/sim/season.ts";
import { readSample, sampleRaw } from "./support/samples.ts";

const raw = sampleRaw("tea-house");
const rush = readSample("tea-house", "rush.json") as DemoRush;
const shape = (s: Scenario) => ({
  kind: s.kind,
  bottleneck: s.bottleneck,
  stations: s.config.stations,
  demand: s.demand(0).slice(0, 20),
  prep: [...s.truth.prepMs].slice(0, 10),
});

describe("scenarios", () => {
  test("the same seed is the same scenario, another seed another; each hides one named bottleneck", () => {
    expect(shape(scenario(3, raw, rush))).toEqual(shape(scenario(3, raw, rush)));
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const s = scenario(seed, raw, rush);
      kinds.add(s.kind);
      expect(s.bottleneck.startsWith(`${s.kind}:`)).toBe(true);
      expect(s.demand(0).length).toBeGreaterThan(200);
      // A station is never left with nothing to make.
      for (const st of s.config.stations) expect(st.categories.length).toBeGreaterThan(0);
    }
    expect(kinds).toEqual(new Set(["misrouted", "short-staffed", "surge"]));
    expect(shape(scenario(4, raw, rush))).not.toEqual(shape(scenario(3, raw, rush)));
  });

  test("a sample with one station can't hide a bottleneck a routing change relieves, and says so", () => {
    expect(() => scenario(1, sampleRaw("coffee-cart"), readSample("coffee-cart", "rush.json") as DemoRush)).toThrow(
      /expected a sample with two stations or more, found 1/,
    );
  });

  test("the log the twin reads is the scenario's first days under the config in force, with every time from the model", () => {
    const s = scenario(1, raw, rush);
    const log = logOf(s);
    expect(log).toHaveLength(LOG_DAYS);
    for (const d of log) {
      expect(d.tickets.length).toBeGreaterThan(200);
      for (const t of d.tickets) expect(t.startedAt !== undefined && t.readyAt !== undefined).toBe(true);
    }
  });
});

describe("the baseline (fixed, D-120)", () => {
  test("from the peak hour, the most-ordered category goes to the station with the fewest units in that hour", () => {
    const config = loadConfig(raw);
    const zone = config.business.timeZone;
    // Two days; 18:00 is the peak (three orders a day), and chai is the most-ordered category there.
    const at = (day: number, hour: number) =>
      Date.parse(`2026-11-0${day}T${String(hour).padStart(2, "0")}:10:00+05:30`);
    const t = (id: string, placedAt: number, station: string, item: string, qty: number) => ({
      orderId: id,
      station,
      placedAt,
      items: [{ item, qty }],
      readyAt: placedAt + 60_000,
    });
    const log = [2, 3].map((d) => ({
      day: `2026-11-0${d}`,
      tickets: [
        t(`${d}a`, at(d, 9), "kitchen", "veg-momos-sf", 5),
        t(`${d}b`, at(d, 18), "tea", "house-special-chai", 3),
        t(`${d}c`, at(d, 18), "tea", "house-special-chai", 2),
        t(`${d}d`, at(d, 18), "kitchen", "salted-fries", 1),
      ],
    }));
    expect(localTimeHour(at(2, 18), zone)).toBe(18);
    expect(baselineChange(config, log)).toEqual({ lever: "routing", target: "tea-coffee", to: "kitchen" });
    // If the most-ordered category's station already has the fewest units in the hour, nothing changes: chai 3 at the
    // tea counter, fries 2 and momos 2 in the kitchen.
    const even = [2, 3].map((d) => ({
      day: `2026-11-0${d}`,
      tickets: [
        t(`${d}b`, at(d, 18), "tea", "house-special-chai", 3),
        t(`${d}c`, at(d, 18), "kitchen", "salted-fries", 2),
        t(`${d}d`, at(d, 18), "kitchen", "veg-momos-sf", 2),
      ],
    }));
    expect(baselineChange(config, even)).toBeUndefined();
  });
});

function localTimeHour(at: number, zone: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", hourCycle: "h23" }).format(at));
}

describe("a season", () => {
  test("three ways over the same days and seeds, summarised against the mark", { timeout: 240_000 }, () => {
    const r = season(raw, rush, { sample: "tea-house", seeds: [1, 2], days: 2 });
    console.log(formatSeason(r));
    expect(r.scenarios.map((s) => s.id)).toEqual(["s1", "s2"]);
    for (const s of r.scenarios) {
      expect(s.bottleneck).not.toBe("");
      // Routing moves where work waits, never how much is made.
      expect(s.baseline.throughput).toBe(s.none.throughput);
      expect(s.agent.throughput).toBe(s.none.throughput);
    }
    expect(r.summary.of).toBe(2);
    expect(r.pass).toBe(markOf(r));
  });

  test.each([
    ["season-build.json", 1, false],
    ["season.json", 1000, true],
  ] as const)(
    "the committed %s covers its 20 seeds, and its verdict is the mark's arithmetic on its own figures",
    (file, from, heldOut) => {
      const path = fileURLToPath(new URL(`../docs/twin/${file}`, import.meta.url));
      expect(existsSync(path)).toBe(true);
      const r = JSON.parse(readFileSync(path, "utf8")) as SeasonReport;
      expect(r.seeds).toEqual(Array.from({ length: 20 }, (_, i) => i + from));
      expect(r.heldOut === true).toBe(heldOut);
      expect(Object.values(r.summary.byKind ?? {}).reduce((a, k) => a + k.of, 0)).toBe(20);
      expect(r.scenarios).toHaveLength(20);
      expect(r.days).toBe(30);
      expect(r.pass).toBe(markOf(r));
      console.log(
        `committed season: twin p90 ${r.summary.p90Change}, baseline ${r.summary.baselineP90Change}, throughput ${r.summary.throughputChange}, twin below baseline ${r.summary.agentBeatsBaseline}/${r.summary.of}, pass ${r.pass}`,
      );
    },
  );
});

/** D-120's mark, recomputed from a report's scenarios. */
function markOf(r: SeasonReport): boolean {
  const rel = (x: number, of: number) => (of === 0 ? 0 : (x - of) / of);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const agent = mean(r.scenarios.map((s) => rel(s.agent.p90Ms, s.none.p90Ms)));
  const base = mean(r.scenarios.map((s) => rel(s.baseline.p90Ms, s.none.p90Ms)));
  const thr = mean(r.scenarios.map((s) => rel(s.agent.throughput, s.none.throughput)));
  const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
  expect(r.summary.p90Change).toBe(round4(agent));
  expect(r.summary.agentBeatsBaseline).toBe(r.scenarios.filter((s) => s.agent.p90Ms < s.baseline.p90Ms).length);
  return round4(agent) <= PASS_P90_CHANGE && round4(thr) >= 0 && round4(agent) < round4(base);
}
