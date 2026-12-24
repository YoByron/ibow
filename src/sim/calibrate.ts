/**
 * Calibration (D-111): estimate the model from a day, replay that day's arrivals through it, and compare simulated with
 * real order-to-ready (placed to the ticket's last line ready) at p50 and p90, per station. Only tickets that were ready
 * in reality are compared, on both sides. The verdict is honest: a station is `within` only when both quantiles are within
 * the tolerance, and a station with too few tickets to say is reported as such, never as a pass.
 */

import { type Estimate, estimate, type KnownConfig, quantile } from "./estimate.ts";
import { arrivalsOf, simulate } from "./model.ts";
import type { Ticket } from "./tickets.ts";

/** Simulated within 20% of real, the M18 checkpoint's bar. */
export const TOLERANCE = 0.2;
/** Fewer ready tickets than this at a station and its quantiles say too little to call. */
export const MIN_TICKETS = 20;

export interface Quantiles {
  p50: number;
  p90: number;
}

export interface StationCalibration {
  id: string;
  staff: number;
  staffFrom: "config" | "log";
  tickets: number;
  compared: number;
  startUnknown: boolean;
  real: Quantiles;
  sim: Quantiles;
  /** |sim − real| / real for each quantile; 0 when both are 0. */
  error: Quantiles;
  verdict: "within" | "outside" | "too few";
}

export interface Calibration {
  seed: number;
  tolerance: number;
  stations: StationCalibration[];
  /** True when every station with enough tickets is within, and at least one has enough. */
  within: boolean;
  estimate: Estimate;
}

const rel = (sim: number, real: number) => (real === 0 ? (sim === 0 ? 0 : 1) : Math.abs(sim - real) / real);

export function calibrate(tickets: readonly Ticket[], known: KnownConfig = {}, seed = 1): Calibration {
  const est = estimate(tickets, known);
  const sim = simulate(arrivalsOf(tickets), est.params, seed);
  const simByKey = new Map(sim.tickets.map((t) => [`${t.orderId}|${t.station}`, t]));
  const stations = est.stations.map((s): StationCalibration => {
    const ready = tickets.filter((t) => t.station === s.id && t.readyAt !== undefined);
    const realWaits = ready.map((t) => (t.readyAt as number) - t.placedAt);
    const simWaits = ready.map((t) => {
      const m = simByKey.get(`${t.orderId}|${t.station}`);
      if (m === undefined) throw new Error(`calibrate: expected a simulated ticket for ${t.orderId} at ${t.station}`);
      return m.readyAt - m.placedAt;
    });
    const real = { p50: quantile(realWaits, 0.5), p90: quantile(realWaits, 0.9) };
    const simQ = { p50: quantile(simWaits, 0.5), p90: quantile(simWaits, 0.9) };
    const error = { p50: rel(simQ.p50, real.p50), p90: rel(simQ.p90, real.p90) };
    const verdict =
      ready.length < MIN_TICKETS ? "too few" : error.p50 <= TOLERANCE && error.p90 <= TOLERANCE ? "within" : "outside";
    return {
      id: s.id,
      staff: s.staff,
      staffFrom: s.staffFrom,
      tickets: s.tickets,
      compared: ready.length,
      startUnknown: s.startUnknown,
      real,
      sim: simQ,
      error,
      verdict,
    };
  });
  const judged = stations.filter((s) => s.verdict !== "too few");
  return {
    seed,
    tolerance: TOLERANCE,
    stations,
    within: judged.length > 0 && judged.every((s) => s.verdict === "within"),
    estimate: est,
  };
}

const sec = (ms: number) => `${Math.round(ms / 1000)}s`;
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The report as plain lines, for the terminal. */
export function formatCalibration(day: string, c: Calibration): string {
  const lines = [`Calibration of ${day} (seed ${c.seed}, tolerance ${pct(c.tolerance)}): order placed to ready`];
  for (const s of c.stations) {
    lines.push(
      `  ${s.id}: ${s.compared} of ${s.tickets} tickets ready, staff ${s.staff} (${s.staffFrom})` +
        `${s.startUnknown ? ", no start times: work includes the queue" : ""}`,
      `    real p50 ${sec(s.real.p50)} p90 ${sec(s.real.p90)} · simulated p50 ${sec(s.sim.p50)} p90 ${sec(s.sim.p90)}` +
        ` · off by ${pct(s.error.p50)} and ${pct(s.error.p90)} · ${s.verdict}`,
    );
  }
  lines.push(
    c.within
      ? "Verdict: the model reproduces this day within tolerance."
      : "Verdict: the model does NOT reproduce this day within tolerance; do not trust its rehearsals yet.",
  );
  return lines.join("\n");
}
