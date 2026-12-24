/**
 * The twin's shared shapes for M20 ("the twin dreams"): a proposal's rehearsal and forecast, what was measured after it,
 * the public timeline's entries, and a simulated season's report. Types only; the engine lives in `src/sim`, the routes
 * in `src/server`, the screens in `src/client`. Every figure here is built by code from the operational log or the
 * station model, never written by a model, and none names a person (Principle 7).
 */

/** How a day of work went, by order-to-ready time and how much was made. */
export interface WaitFigures {
  /** Placed to ready, median and 90th percentile, in ms. */
  p50Ms: number;
  p90Ms: number;
  /**
   * Units made ready over the span measured (each line's quantity): routing merges or splits an order's tickets, so
   * units are what compare across set-ups (D-122). Waits are per order, placed to its last part ready.
   */
  throughput: number;
}

/** What a rehearsal predicts for one lever change, over seeded runs of the calibrated station model. */
export interface Forecast {
  /** The log the model was calibrated on: its business days and ticket count; `calibrated` false means config only. */
  basis: { days: string[]; tickets: number; calibrated: boolean };
  /** The seeds run, one model run each for before and after. */
  seeds: number[];
  /** The station whose p90 moves most, when one does. */
  station?: string;
  /** Whole business, as it is and with the change, medians over the runs. */
  before: WaitFigures;
  after: WaitFigures;
  /** The lowest and highest `after.p90Ms` over the runs: how sure the forecast is. */
  p90RangeMs: [number, number];
}

/** A proposal's rehearsal: a forecast, or why its lever can't be rehearsed (a flag, a layout). */
export type Rehearsal = { rehearsed: true; forecast: Forecast } | { rehearsed: false; reason: string };

/** What happened after an approved proposal, over the measured days, read from the operational log. */
export interface Measured extends WaitFigures {
  days: string[];
  /** The forecast's p90 against this one, |predicted - measured| / measured, when the proposal was rehearsed. */
  p90Error?: number;
}

export type TimelineKind = "noticed" | "proposed" | "decided" | "measured" | "reverted";

/** One line of the twin's public timeline: built by code, no person named (a role at most). */
export interface TimelineEntry {
  at: number;
  kind: TimelineKind;
  proposal?: number;
  /** One plain sentence, built from a template and figures. */
  text: string;
  /** The figures the sentence uses, by name, for the screen to draw. */
  figures?: Record<string, number>;
}

/** One scenario of a simulated season: a business with a hidden bottleneck, run three ways over the same seeds. */
export interface SeasonScenario {
  id: string;
  /** The kind of bottleneck planted (misrouted, short-staffed, surge), for the per-kind summary. */
  kind?: string;
  /** Revealed only in the report, never to the proposer. */
  bottleneck: string;
  none: WaitFigures;
  baseline: WaitFigures & { change?: unknown };
  agent: WaitFigures & { change?: unknown; forecast?: Forecast };
}

/** A season's result against experiment 3's pass mark, fixed in advance (D-120). */
export interface SeasonReport {
  sample: string;
  days: number;
  seeds: number[];
  /** Scenario seeds the twin was never built or tuned on (D-120's reserved range, 1000 and up). */
  heldOut?: boolean;
  scenarios: SeasonScenario[];
  /** Over all scenarios: agent p90 down at least 15% from none, throughput not lower, and the agent beats the baseline. */
  pass: boolean;
  summary: {
    p90Change: number;
    throughputChange: number;
    agentBeatsBaseline: number;
    of: number;
    /** The baseline's mean p90 change against none, which the agent's must be below (D-120). */
    baselineP90Change?: number;
    /** The same means per bottleneck kind: the claim holds only as far as each kind does (D-124). */
    byKind?: Record<string, { of: number; p90Change: number; baselineP90Change: number }>;
  };
}
