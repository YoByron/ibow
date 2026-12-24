/** What the rehearsal figure and the season report draw (D-127): minutes, bar widths and changes, worked out in code. */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseSeason, percentChange, seasonRows, waitRows } from "../src/client/twin-view.ts";
import type { SeasonReport } from "../src/core/forecast.ts";

const MIN = 60_000;
const fixture = JSON.parse(readFileSync(new URL("./fixtures/season.json", import.meta.url), "utf8")) as unknown;

describe("the rehearsal figure", () => {
  test("p50 and p90 before and after, in minutes, as widths of the longest", () => {
    const rows = waitRows(
      { p50Ms: 6 * MIN, p90Ms: 12 * MIN, throughput: 1 },
      { p50Ms: 5 * MIN, p90Ms: 9 * MIN, throughput: 1 },
    );
    expect(rows).toEqual([
      { key: "p50", before: 6, after: 5, beforePct: 50, afterPct: 42 },
      { key: "p90", before: 12, after: 9, beforePct: 100, afterPct: 75 },
    ]);
  });

  test("zero waits draw empty bars, not a division by zero", () => {
    const zero = { p50Ms: 0, p90Ms: 0, throughput: 0 };
    expect(waitRows(zero, zero).every((r) => r.beforePct === 0 && r.afterPct === 0)).toBe(true);
  });

  test("a change is a whole percent of the first figure, signed", () => {
    expect(percentChange(1080000, 840000)).toBe(-22);
    expect(percentChange(0, 5)).toBe(0);
  });
});

describe("the season report", () => {
  test("a report that holds the shape is read, each scenario three ways against no change", () => {
    const report = parseSeason(fixture) as SeasonReport;
    expect(report.pass).toBe(false);
    const rows = seasonRows(report);
    expect(rows[0]).toEqual({
      id: "slow-kitchen",
      bottleneck: "kitchen",
      ways: [
        { way: "none", p90: 18, p90Change: 0, throughput: 2100 },
        { way: "baseline", p90: 16.5, p90Change: -8, throughput: 2100 },
        { way: "agent", p90: 14, p90Change: -22, throughput: 2110 },
      ],
      agentBest: true,
    });
    expect(rows[1]?.agentBest).toBe(true);
  });

  test("anything else is no report, so the page says there is no season yet", () => {
    expect(parseSeason(undefined)).toBeUndefined();
    expect(parseSeason({ sample: "x" })).toBeUndefined();
    expect(parseSeason({ ...(fixture as object), scenarios: [{ id: 1 }] })).toBeUndefined();
  });
});
