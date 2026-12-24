/**
 * The twin proposes (D-123): deterministic code, no model. It lists a bounded set of changes on the levers that move work
 * (every category to every other station; an item off, or capped, for the two items with the most work at the busiest
 * station), rehearses each over the same basis, and picks only the single best one that beats the set-up in force by the
 * margin: p90 order-to-ready down at least `MARGIN` with no fewer units made. Otherwise it picks nothing, and says what it
 * noticed. Each run's sentence is built here from a template and figures; it names no person. Nothing is applied here:
 * the server stores the pick as a proposal for the owner to decide.
 */

import type { Config } from "../core/config.ts";
import type { Forecast } from "../core/forecast.ts";
import type { Change } from "../core/levers.ts";
import type { Evidence } from "../core/proposals.ts";
import { rehearseMany, type TwinBasis } from "./rehearse.ts";

/** A pick must cut the p90 by at least this much, making no less. */
export const MARGIN = 0.1;
/** Changes rehearsed per run, at most. */
export const MAX_CANDIDATES = 24;
/** Items considered for an availability or count change. */
const ITEM_CANDIDATES = 2;

export interface TwinPick {
  change: Change;
  forecast: Forecast;
  /** The reason stored with the proposal: one code-built sentence. */
  why: string;
  evidence: Evidence[];
}

/** What one run of the twin found: its sentence and figures for the audit trail, and its pick, if any. */
export interface TwinRun {
  text: string;
  figures: Record<string, number>;
  pick?: TwinPick;
}

/** The changes a run rehearses, in a fixed order: routing first, then items at the busiest station. */
export function candidates(config: Config, basis: TwinBasis): Change[] {
  const out: Change[] = [];
  const ordered = new Set(basis.orders.flatMap((o) => o.items.map((i) => basis.categoryOf.get(i.item))));
  for (const cat of config.catalog.categories) {
    if (!ordered.has(cat.id)) continue;
    const home = config.stationByCategory.get(cat.id);
    // A station is never left with nothing to make: stations.json refuses a station without a category.
    if (home !== undefined && home.categories.length < 2) continue;
    for (const s of config.stations) if (s.id !== home?.id) out.push({ lever: "routing", target: cat.id, to: s.id });
  }
  // The busiest station: the most work (units × work time) over the basis; its two heaviest items.
  const work = new Map<string, number>();
  const units = new Map<string, Map<string, number>>();
  for (const o of basis.orders) {
    const perDay = units.get(o.day) ?? new Map<string, number>();
    for (const { item, qty } of o.items) {
      const station = basis.route.get(item) as string;
      const ms = basis.params.prepMs.get(item) ?? basis.params.stations.get(station)?.fallbackPrepMs ?? 0;
      work.set(`s:${station}`, (work.get(`s:${station}`) ?? 0) + qty * ms);
      work.set(`i:${item}`, (work.get(`i:${item}`) ?? 0) + qty * ms);
      perDay.set(item, (perDay.get(item) ?? 0) + qty);
    }
    units.set(o.day, perDay);
  }
  const top = (prefix: string) =>
    [...work]
      .filter(([k]) => k.startsWith(prefix))
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .map(([k]) => k.slice(2));
  const busiest = top("s:")[0];
  for (const item of top("i:")
    .filter((i) => basis.route.get(i) === busiest)
    .slice(0, ITEM_CANDIDATES)) {
    out.push({ lever: "availability", target: item, to: false });
    const most = Math.max(...[...units.values()].map((d) => d.get(item) ?? 0));
    if (most > 1) out.push({ lever: "count", target: item, to: Math.floor(most * 0.75) });
  }
  return out.slice(0, MAX_CANDIDATES);
}

const minutes = (ms: number) => (ms / 60_000).toFixed(1);

/** Words for a change, from the config's own names. */
export function describeChange(change: Change, config: Config): string {
  const station = (id: unknown) => config.stations.find((s) => s.id === id)?.name ?? String(id);
  const item = (id: string) => config.items.get(id)?.item.name ?? id;
  switch (change.lever) {
    case "routing": {
      const cat = config.catalog.categories.find((c) => c.id === change.target);
      const from = config.stationByCategory.get(change.target);
      return `moving ${cat?.name ?? change.target} from ${from?.name ?? "no station"} to ${station(change.to)}`;
    }
    case "availability":
      return `${change.to ? "putting back" : "taking off"} ${item(change.target)}`;
    case "count":
      return `capping ${item(change.target)} at ${String(change.to)} a day`;
    default:
      return `${change.lever} ${change.target}`;
  }
}

/** One run: rehearse the candidates and keep the best that beats the set-up in force by the margin. */
export function proposeFrom(config: Config, basis: TwinBasis): TwinRun {
  const changes = candidates(config, basis);
  const rehearsals = rehearseMany(changes, basis);
  const days = basis.days.length;
  let best: { change: Change; forecast: Forecast } | undefined;
  let bestOverall: { change: Change; forecast: Forecast } | undefined;
  let before: Forecast["before"] | undefined;
  rehearsals.forEach((r, i) => {
    if (!r.rehearsed) return;
    const f = r.forecast;
    before = f.before;
    const better = (b: { forecast: Forecast } | undefined) =>
      b === undefined ||
      f.after.p90Ms < b.forecast.after.p90Ms ||
      (f.after.p90Ms === b.forecast.after.p90Ms && f.after.p50Ms < b.forecast.after.p50Ms);
    const change = changes[i] as Change;
    if (f.after.throughput >= f.before.throughput && better(bestOverall)) bestOverall = { change, forecast: f };
    const beats = f.after.throughput >= f.before.throughput && f.after.p90Ms <= f.before.p90Ms * (1 - MARGIN);
    if (beats && better(best)) best = { change, forecast: f };
  });
  const figures: Record<string, number> = { candidates: changes.length, days };
  if (before === undefined) {
    return { text: `Nothing to rehearse over the last ${days} days.`, figures };
  }
  figures.beforeP50Ms = before.p50Ms;
  figures.beforeP90Ms = before.p90Ms;
  figures.throughput = before.throughput;
  if (best === undefined) {
    const near = bestOverall;
    if (near !== undefined) {
      figures.bestAfterP90Ms = near.forecast.after.p90Ms;
      figures.bestChangePct = Math.round(((near.forecast.after.p90Ms - before.p90Ms) / before.p90Ms) * 100);
    }
    const text =
      `Checked ${changes.length} changes against the last ${days} days: none brings the 90th-percentile wait of ` +
      `${minutes(before.p90Ms)} minutes down by ${MARGIN * 100}% without making less` +
      (near === undefined
        ? "."
        : `; the closest, ${describeChange(near.change, config)}, would move it by ${figures.bestChangePct}%.`);
    return { text, figures };
  }
  const f = best.forecast;
  figures.afterP50Ms = f.after.p50Ms;
  figures.afterP90Ms = f.after.p90Ms;
  figures.changePct = Math.round(((f.after.p90Ms - before.p90Ms) / before.p90Ms) * 100);
  const what = describeChange(best.change, config);
  const why =
    `Rehearsed over the last ${days} days, ${what} brings the 90th-percentile wait from ${minutes(before.p90Ms)} to ` +
    `${minutes(f.after.p90Ms)} minutes (median ${minutes(before.p50Ms)} to ${minutes(f.after.p50Ms)}), making as much; ` +
    `the best of ${changes.length} changes checked.`;
  const evidence: Evidence[] = [
    { key: "before.p90", label: "90th-percentile wait now, minutes", value: minutes(before.p90Ms) },
    { key: "after.p90", label: "90th-percentile wait with the change, minutes", value: minutes(f.after.p90Ms) },
    { key: "candidates", label: "Changes rehearsed", value: String(changes.length) },
  ];
  return {
    text: `${what[0]?.toUpperCase()}${what.slice(1)} is predicted to cut the 90th-percentile wait by ${-figures.changePct}%; proposed to the owner.`,
    figures,
    pick: { change: best.change, forecast: f, why, evidence },
  };
}
