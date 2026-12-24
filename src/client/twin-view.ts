/**
 * What the rehearsal figure and the season report draw (D-127), worked out without the DOM: minutes, bar widths as a
 * share of the longest wait, changes against no change. The owner's Proposals tab and the public `/twin` page both use it.
 */

import type { SeasonReport, SeasonScenario, WaitFigures } from "../core/forecast.ts";
import { minutes } from "../core/twin-timeline.ts";

export { minutes };

export interface WaitRow {
  key: "p50" | "p90";
  /** Minutes. */
  before: number;
  after: number;
  /** Widths, in whole percent of the longest of the four. */
  beforePct: number;
  afterPct: number;
}

/** p50 and p90, before and after, each bar a share of the longest. */
export function waitRows(before: WaitFigures, after: WaitFigures): WaitRow[] {
  const longest = Math.max(before.p50Ms, before.p90Ms, after.p50Ms, after.p90Ms);
  const pct = (ms: number) => (longest > 0 ? Math.round((ms / longest) * 100) : 0);
  return (["p50", "p90"] as const).map((key) => {
    const b = key === "p50" ? before.p50Ms : before.p90Ms;
    const a = key === "p50" ? after.p50Ms : after.p90Ms;
    return { key, before: minutes(b), after: minutes(a), beforePct: pct(b), afterPct: pct(a) };
  });
}

/** `to` against `from`, in whole percent, signed; 0 when `from` is 0. */
export function percentChange(from: number, to: number): number {
  return from > 0 ? Math.round(((to - from) / from) * 100) : 0;
}

const isWait = (x: unknown): x is WaitFigures => {
  const w = x as Partial<WaitFigures> | null;
  return (
    typeof w === "object" &&
    w !== null &&
    typeof w.p50Ms === "number" &&
    typeof w.p90Ms === "number" &&
    typeof w.throughput === "number"
  );
};

/** The report when it holds the shape of a `SeasonReport`, otherwise undefined (the page then says no season yet). */
export function parseSeason(raw: unknown): SeasonReport | undefined {
  const r = raw as Partial<SeasonReport> | null;
  if (typeof r !== "object" || r === null) return undefined;
  if (typeof r.sample !== "string" || typeof r.days !== "number" || typeof r.pass !== "boolean") return undefined;
  if (!Array.isArray(r.scenarios) || !Array.isArray(r.seeds)) return undefined;
  const s = r.summary as Partial<SeasonReport["summary"]> | undefined;
  if (
    typeof s !== "object" ||
    s === null ||
    ["p90Change", "throughputChange", "agentBeatsBaseline", "of"].some(
      (k) => typeof (s as Record<string, unknown>)[k] !== "number",
    )
  ) {
    return undefined;
  }
  const ok = (x: Partial<SeasonScenario>) =>
    typeof x.id === "string" &&
    typeof x.bottleneck === "string" &&
    isWait(x.none) &&
    isWait(x.baseline) &&
    isWait(x.agent);
  return r.scenarios.every(ok) ? (r as SeasonReport) : undefined;
}

export type Way = "none" | "baseline" | "agent";

export interface SeasonRow {
  id: string;
  bottleneck: string;
  ways: { way: Way; p90: number; p90Change: number; throughput: number }[];
  /** The agent's p90 below the baseline's, with throughput not lower. */
  agentBest: boolean;
}

export function seasonRows(report: SeasonReport): SeasonRow[] {
  return report.scenarios.map((s) => ({
    id: s.id,
    bottleneck: s.bottleneck,
    ways: (["none", "baseline", "agent"] as const).map((way) => ({
      way,
      p90: minutes(s[way].p90Ms),
      p90Change: percentChange(s.none.p90Ms, s[way].p90Ms),
      throughput: s[way].throughput,
    })),
    agentBest: s.agent.p90Ms < s.baseline.p90Ms && s.agent.throughput >= s.baseline.throughput,
  }));
}
