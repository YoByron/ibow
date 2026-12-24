/**
 * A simulated season (D-120, D-124): generated scenarios, each a sample business with one hidden bottleneck, run three
 * ways over the same fresh days and model seeds (no change, the rule-based baseline, the twin) and scored against the
 * pass mark fixed in advance. The twin and the baseline see what an install would: the config in force and a log of the
 * scenario's first days; neither is ever given the bottleneck. Deterministic: the same seed is the same scenario.
 */

import { addDays } from "../core/calendar.ts";
import { type Config, loadConfig, type RawConfig } from "../core/config.ts";
import type { SeasonReport, SeasonScenario, WaitFigures } from "../core/forecast.ts";
import { hourly, localTime, peakHour, type Sale } from "../core/insights.ts";
import type { Change } from "../core/levers.ts";
import { type DemoRush, HOUR_WEIGHTS, openSlots, zonedTime } from "../demo/seed.ts";
import { CONFIG_CARRY_MS, CONFIG_PICKUP_MS, configParams, ticketsOf } from "./config-model.ts";
import { type ModelParams, prng, simulate } from "./model.ts";
import { proposeFrom } from "./propose.ts";
import { basisOf, type LogDay, type LogOrder, REHEARSAL_DAYS, rehearse, type TwinBasis } from "./rehearse.ts";

/** Days of log under no change that the twin and the baseline read before deciding. */
export const LOG_DAYS = REHEARSAL_DAYS;
/** Model seeds each way is run over, the same for all three. */
export const MODEL_SEEDS: readonly number[] = [1, 2, 3];
/** The pass mark (D-120): p90 down at least 15% against no change, over all scenarios. */
export const PASS_P90_CHANGE = -0.15;
/** The first day of every scenario's calendar. */
const FIRST_DAY = "2026-11-02";
/** Real work runs 70% to 140% of what is predicted, a wider spread than the config-only model assumes. */
const TRUE_SPREAD: readonly number[] = Array.from({ length: 15 }, (_, i) => 0.7 + i * 0.05);

export type BottleneckKind = "misrouted" | "short-staffed" | "surge";

/** One generated business: what the twin may see (`config`, the log) and what only the season knows. */
export interface Scenario {
  id: string;
  seed: number;
  kind: BottleneckKind;
  /** Revealed only in the report. */
  bottleneck: string;
  /** The config in force, as an install would have it. */
  config: Config;
  /** The real kitchen: true staff and work times, which the config only approximates. */
  truth: ModelParams;
  /** Day `k`'s orders (0 is the first day of the log). */
  demand(k: number): LogOrder[];
}

const pick = <T>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;

/**
 * The scenario of one seed, from a sample's raw config and rush. Fails loudly on a sample with one station: a routing
 * change needs somewhere to move work to.
 */
export function scenario(seed: number, raw: RawConfig, rush: DemoRush): Scenario {
  const base = loadConfig(raw);
  if (base.stations.length < 2) {
    throw new Error(
      `scenario: expected a sample with two stations or more, found ${base.stations.length}; try --sample tea-house`,
    );
  }
  const rand = prng(seed * 7919 + 17);
  const stations = structuredClone(raw.stations) as {
    id: string;
    name: string;
    categories: string[];
    staff?: number;
  }[];
  const prepOf = (item: string) => (base.items.get(item)?.item.prepSeconds ?? 120) * 1000;
  // Work each category and station carries over the sample's baskets: units × work time.
  const catWork = new Map<string, number>();
  for (const o of rush.orders) {
    for (const l of o.lines) {
      const cat = base.items.get(l.itemId)?.categoryId as string;
      catWork.set(cat, (catWork.get(cat) ?? 0) + l.qty * prepOf(l.itemId));
    }
  }
  const stationWork = (id: string) =>
    (stations.find((s) => s.id === id)?.categories ?? []).reduce((n, c) => n + (catWork.get(c) ?? 0), 0);
  const weights = rush.hourWeights ?? HOUR_WEIGHTS;
  const slots = openSlots(weights, base.business.hours);
  const peakHours = new Set(
    [...slots]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3)
      .map((s) => s.hour),
  );
  const kinds: BottleneckKind[] = ["misrouted", "short-staffed", "surge"];
  let kind = pick(rand, kinds);
  let bottleneck = "";
  let peakScale = 1;
  let surgeItem: string | undefined;
  if (kind === "short-staffed") {
    const crewed = stations.filter((s) => (s.staff ?? 1) >= 2).sort((a, b) => stationWork(b.id) - stationWork(a.id));
    const s = crewed[0];
    if (s === undefined) kind = "surge";
    else {
      const was = s.staff ?? 1;
      s.staff = was - 1;
      peakScale = 1.4;
      bottleneck = `short-staffed: ${s.name} has ${s.staff} of its usual ${was} people, with 40% more orders at the peak`;
    }
  }
  if (kind === "misrouted") {
    // A category moved to a station it overloads at the peak (work arriving faster than its people make it, by the
    // sample's baskets), never leaving its own station with nothing to make; without such a move, the heaviest one.
    const peakPerHour =
      (rush.orders.length * Math.max(...slots.map((x) => x.weight))) / slots.reduce((n, x) => n + x.weight, 0);
    // As the model works: each order's ticket at a station takes its slowest item there.
    const loadWith = (st: (typeof stations)[number], cat: string) => {
      const cats = new Set([...st.categories, cat]);
      let ms = 0;
      for (const o of rush.orders) {
        const here = o.lines.filter((l) => cats.has(base.items.get(l.itemId)?.categoryId as string));
        ms += Math.max(0, ...here.map((l) => prepOf(l.itemId)));
      }
      return (peakPerHour * ms) / rush.orders.length / ((st.staff ?? 1) * 3_600_000);
    };
    const moves = [...catWork.keys()]
      .filter(
        (c) =>
          (catWork.get(c) ?? 0) > 0 && (stations.find((x) => x.categories.includes(c))?.categories.length ?? 0) > 1,
      )
      .sort()
      .flatMap((c) =>
        stations.filter((st) => !st.categories.includes(c)).map((st) => ({ c, st, load: loadWith(st, c) })),
      );
    const over = moves.filter((m) => m.load > 1);
    const move = over.length > 0 ? pick(rand, over) : [...moves].sort((x, y) => y.load - x.load)[0];
    if (move === undefined)
      throw new Error("scenario: expected a category that can move to another station, found none");
    const { c: cat, st: to } = move;
    const home = stations.find((st) => st.categories.includes(cat)) as (typeof stations)[number];
    home.categories = home.categories.filter((c) => c !== cat);
    to.categories = [...to.categories, cat];
    const catName = base.catalog.categories.find((c) => c.id === cat)?.name ?? cat;
    bottleneck = `misrouted: ${catName} is made at ${to.name} (${to.staff ?? 1} at work), which it overloads at the peak, instead of ${home.name}`;
  }
  if (kind === "surge") {
    const items = [...new Set(rush.orders.flatMap((o) => o.lines.map((l) => l.itemId)))].sort();
    surgeItem = pick(rand, items);
    bottleneck = `surge: ${base.items.get(surgeItem)?.item.name ?? surgeItem} is ordered in a rush at the peak, about half as many orders again`;
  }
  const config = loadConfig({ ...raw, stations });
  // The real kitchen: each item takes 90% to 110% of its catalog time, and work spreads wider than config assumes.
  const truth = configParams(config);
  const prepMs = new Map([...truth.prepMs].map(([id, ms]) => [id, Math.round(ms * (0.9 + 0.2 * rand()))]));
  const truthStations = new Map(
    [...truth.stations].map(([id, s]) => [
      id,
      { ...s, spread: TRUE_SPREAD, pickupMs: CONFIG_PICKUP_MS, carryMs: CONFIG_CARRY_MS },
    ]),
  );
  const scale = 0.9 + 0.2 * rand();
  const zone = config.business.timeZone;
  const weightSum = slots.reduce((a, s) => a + s.weight, 0);
  const demand = (k: number): LogOrder[] => {
    const day = addDays(FIRST_DAY, k);
    const r = prng(seed * 1_000_003 + k * 7_919);
    const size = rush.orders.length * scale * (0.9 + 0.2 * r());
    const out: LogOrder[] = [];
    let n = 0;
    for (const { hour, weight, from, to } of slots) {
      const busy = peakHours.has(hour);
      const count = Math.round(((size * weight) / weightSum) * (busy ? peakScale : 1) * (0.85 + 0.3 * r()));
      const surge = busy && surgeItem !== undefined ? Math.round(count * 0.5) : 0;
      for (let i = 0; i < count + surge; i++) {
        const at = zonedTime(day, hour * 60 + from, zone) + Math.floor(r() * (to - from) * 60_000);
        const lines =
          i < count
            ? pick(r, rush.orders).lines.map((l) => ({ item: l.itemId, qty: l.qty }))
            : [{ item: surgeItem as string, qty: 1 + Math.floor(r() * 2) }];
        out.push({ orderId: `${k}-${n++}`, placedAt: at, items: lines, day });
      }
    }
    return out.sort((a, b) => a.placedAt - b.placedAt);
  };
  return {
    id: `s${seed}`,
    seed,
    kind,
    bottleneck,
    config,
    truth: { stations: truthStations, prepMs },
    demand,
  };
}

/** The log an install would have of the scenario's first days, under the config in force: tickets per day. */
export function logOf(s: Scenario): LogDay[] {
  const route = routeOf(s.config);
  return Array.from({ length: LOG_DAYS }, (_, k) => {
    const orders = s.demand(k);
    const day = simulate(ticketsOf(orders, route), s.truth, s.seed * 100 + k);
    return {
      day: orders[0]?.day ?? addDays(FIRST_DAY, k),
      tickets: day.tickets.map((t) => ({ ...t, items: [...t.items] })),
    };
  });
}

const routeOf = (config: Config) =>
  new Map(
    [...config.items].flatMap(([id, { categoryId }]) => {
      const s = config.stationByCategory.get(categoryId);
      return s === undefined ? [] : [[id, s.id] as const];
    }),
  );

/**
 * The baseline (D-120, fixed): from insights' peak hour over the log days, route the category with the most units
 * ordered in that hour to the station with the fewest units in that hour, if that is another station.
 */
export function baselineChange(config: Config, log: readonly LogDay[]): Change | undefined {
  const zone = config.business.timeZone;
  const sales: Sale[] = [];
  for (const d of log) {
    const byOrder = new Map<string, Sale>();
    for (const t of d.tickets) {
      const sale = byOrder.get(t.orderId) ?? { createdAt: t.placedAt, lines: [], received: [] };
      byOrder.set(t.orderId, {
        ...sale,
        lines: [...sale.lines, ...t.items.map((i) => ({ itemId: i.item, name: i.item, qty: i.qty, unitMinor: 0 }))],
      });
    }
    sales.push(...byOrder.values());
  }
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, items: 0, orderedMinor: 0 }));
  for (const d of log) {
    for (const b of hourly(sales, d.day, zone)) {
      const sum = buckets[b.hour] as (typeof buckets)[number];
      sum.orders += b.orders;
      sum.items += b.items;
      sum.orderedMinor += b.orderedMinor;
    }
  }
  const peak = peakHour(buckets);
  if (peak === null) return undefined;
  const inPeak = sales.filter((s) => localTime(s.createdAt, zone).hour === peak.hour);
  const catUnits = new Map<string, number>();
  const stationUnits = new Map(config.stations.map((s) => [s.id, 0]));
  for (const s of inPeak) {
    for (const l of s.lines) {
      const cat = config.items.get(l.itemId)?.categoryId;
      if (cat === undefined) continue;
      catUnits.set(cat, (catUnits.get(cat) ?? 0) + l.qty);
      const st = config.stationByCategory.get(cat)?.id;
      if (st !== undefined) stationUnits.set(st, (stationUnits.get(st) ?? 0) + l.qty);
    }
  }
  const order = config.catalog.categories.map((c) => c.id);
  const top = [...catUnits].sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))[0];
  if (top === undefined) return undefined;
  let least: string | undefined;
  for (const s of config.stations) {
    if (least === undefined || (stationUnits.get(s.id) ?? 0) < (stationUnits.get(least) ?? 0)) least = s.id;
  }
  const home = config.stationByCategory.get(top[0])?.id;
  return least === undefined || least === home ? undefined : { lever: "routing", target: top[0], to: least };
}

/** The scenario's evaluation days as a basis over the real kitchen, so each way is a rehearsal on the truth. */
function evalBasis(s: Scenario, days: number): TwinBasis {
  const orders = Array.from({ length: days }, (_, i) => s.demand(LOG_DAYS + i)).flat();
  return {
    days: [...new Set(orders.map((o) => o.day))],
    tickets: 0,
    calibrated: true,
    orders,
    params: s.truth,
    route: routeOf(s.config),
    categoryOf: new Map([...s.config.items].map(([id, { categoryId }]) => [id, categoryId])),
  };
}

/** Each way's figures over the evaluation days: medians over the model seeds. */
function figuresWith(change: Change | undefined, b: TwinBasis): { none: WaitFigures; way: WaitFigures } {
  // With no change, "with" is the same as "as it is": a routing to the station it already has.
  const c: Change = change ?? {
    lever: "routing",
    target: b.categoryOf.values().next().value as string,
    to: b.route.get(b.categoryOf.keys().next().value as string) as string,
  };
  const r = rehearse(c, b, MODEL_SEEDS);
  if (!r.rehearsed)
    throw new Error(`season: expected the evaluation to rehearse ${JSON.stringify(c)}, found ${r.reason}`);
  return { none: r.forecast.before, way: r.forecast.after };
}

/** One scenario, three ways. The twin is given the config and the log, never the scenario. */
export function runScenario(s: Scenario, days: number): SeasonScenario {
  const log = logOf(s);
  const basis = basisOf(log, s.config);
  const twin = "reason" in basis ? undefined : proposeFrom(s.config, basis).pick;
  const base = baselineChange(s.config, log);
  const evalDays = evalBasis(s, days);
  const none = figuresWith(undefined, evalDays).none;
  const baseline = figuresWith(base, evalDays).way;
  const agent = figuresWith(twin?.change, evalDays).way;
  return {
    id: s.id,
    kind: s.kind,
    bottleneck: s.bottleneck,
    none,
    baseline: { ...baseline, ...(base === undefined ? {} : { change: base }) },
    agent: { ...agent, ...(twin === undefined ? {} : { change: twin.change, forecast: twin.forecast }) },
  };
}

const rel = (x: number, of: number) => (of === 0 ? 0 : (x - of) / of);
const mean = (xs: readonly number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** Scenario seeds from here up are held out: never run while building or tuning (D-120). */
export const HELD_OUT_FROM = 1000;

/** The season over the given scenario seeds, scored against D-120's mark. */
export function season(raw: RawConfig, rush: DemoRush, opts: { sample: string; seeds: number[]; days: number }) {
  const scenarios = opts.seeds.map((seed) => runScenario(scenario(seed, raw, rush), opts.days));
  const p90Change = round4(mean(scenarios.map((x) => rel(x.agent.p90Ms, x.none.p90Ms))));
  const baselineP90Change = round4(mean(scenarios.map((x) => rel(x.baseline.p90Ms, x.none.p90Ms))));
  const throughputChange = round4(mean(scenarios.map((x) => rel(x.agent.throughput, x.none.throughput))));
  const agentBeatsBaseline = scenarios.filter((x) => x.agent.p90Ms < x.baseline.p90Ms).length;
  const byKind: Record<string, { of: number; p90Change: number; baselineP90Change: number }> = {};
  for (const k of [...new Set(scenarios.map((x) => x.kind ?? "other"))].sort()) {
    const of = scenarios.filter((x) => (x.kind ?? "other") === k);
    byKind[k] = {
      of: of.length,
      p90Change: round4(mean(of.map((x) => rel(x.agent.p90Ms, x.none.p90Ms)))),
      baselineP90Change: round4(mean(of.map((x) => rel(x.baseline.p90Ms, x.none.p90Ms)))),
    };
  }
  const report: SeasonReport = {
    sample: opts.sample,
    days: opts.days,
    seeds: opts.seeds,
    ...(opts.seeds.every((s) => s >= HELD_OUT_FROM) ? { heldOut: true } : {}),
    scenarios,
    pass: p90Change <= PASS_P90_CHANGE && throughputChange >= 0 && p90Change < baselineP90Change,
    summary: { p90Change, throughputChange, agentBeatsBaseline, of: scenarios.length, baselineP90Change, byKind },
  };
  return report;
}

const pct = (x: number) => `${x > 0 ? "+" : ""}${Math.round(x * 1000) / 10}%`;
const min = (ms: number) => `${(ms / 60_000).toFixed(1)}m`;

/** The report as plain lines, for the terminal. */
export function formatSeason(r: SeasonReport): string {
  const lines = [
    `Season of ${r.sample}: ${r.scenarios.length} scenarios (seeds ${r.seeds[0]}-${r.seeds.at(-1)}), ${r.days} days each, model seeds ${MODEL_SEEDS.join(",")}`,
  ];
  for (const s of r.scenarios) {
    const ch = (c: unknown) => (c === undefined ? "no change" : JSON.stringify(c));
    lines.push(
      `  ${s.id} ${s.bottleneck}`,
      `    p90 none ${min(s.none.p90Ms)} · baseline ${min(s.baseline.p90Ms)} (${ch(s.baseline.change)}) · twin ${min(s.agent.p90Ms)} (${ch(s.agent.change)})`,
    );
  }
  const sm = r.summary;
  lines.push(
    ...Object.entries(sm.byKind ?? {}).map(
      ([k, v]) => `  ${k} (${v.of}): twin p90 ${pct(v.p90Change)}, baseline ${pct(v.baselineP90Change)}`,
    ),
    `Twin p90 ${pct(sm.p90Change)} against no change (mark ${pct(PASS_P90_CHANGE)} or lower), baseline ${pct(sm.baselineP90Change ?? 0)}; throughput ${pct(sm.throughputChange)}; twin below baseline in ${sm.agentBeatsBaseline} of ${sm.of}`,
    r.pass ? "Verdict: PASS against D-120's mark." : "Verdict: FAIL against D-120's mark.",
  );
  return lines.join("\n");
}
