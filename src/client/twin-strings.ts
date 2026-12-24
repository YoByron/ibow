/**
 * Every string of the twin's public page (`/twin`, D-125), kept apart from the other pages' so none of their bundles
 * carries them. The timeline's sentences come from the server, built by code from templates (D-126).
 */

export const twinEn = {
  title: "The twin",
  lead: "A model of this business's stations that rehearses a change before anyone is asked to make it. Here is what it noticed, what was proposed, what the rehearsal predicted and what was measured. A person decides every change.",
  failed: "Something went wrong. Try again.",
  retry: "Try again",
  seasonTitle: "The season",
  seasonHint:
    "Generated businesses, each with a hidden bottleneck, run three ways over the same seeds: no change, the rule-based baseline, and the twin.",
  seasonNone: "No season has been run yet.",
  seasonPass: "Passed the mark",
  seasonFail: "Missed the mark",
  seasonMark:
    "The mark, fixed in advance: the long wait (p90) down at least 15% on average, no fewer items made, and the twin's change below the rule-based baseline's.",
  seasonMeta: "{sample}, {days} days, {seeds} seeds",
  seasonLong: "Long wait (p90)",
  seasonThroughput: "Items made",
  seasonBaseline: "Rule-based baseline",
  seasonHeldOut: "Scored on scenarios the twin was never built or tuned on.",
  seasonBuilt: "Scored on the scenarios the twin was built on; the held-out run is the real test.",
  byKindTitle: "By kind of bottleneck",
  byKindRow: "{of} scenarios · twin {twin} · rule-based {baseline}",
  bottleneckMisrouted: "A dish made at the wrong station",
  bottleneckShortStaffed: "A station short of staff",
  bottleneckSurge: "A rush on one item",
  bottleneckOther: "Other",
  seasonBeats: "Twin ahead of baseline",
  seasonBeatsValue: "{n} of {of}",
  scenarioBottleneck: "Hidden bottleneck: {station}",
  wayNone: "No change",
  wayBaseline: "Rule-based",
  wayAgent: "Twin",
  wayFigures: "{p90} min · {change} · {units} items",
  timelineTitle: "Timeline",
  timelineNone: "Nothing yet. When the twin notices something or a change is proposed, it appears here.",
  kindNoticed: "Noticed",
  kindProposed: "Proposed",
  kindDecided: "Decided",
  kindMeasured: "Measured",
  kindReverted: "Reverted",
  before: "As it was",
  after: "With the change",
  predicted: "Predicted",
  measured: "Measured",
  typical: "Typical wait",
  long: "Long wait (p90)",
  figure: "{before} → {after} min",
  foot: "ibow, free and open source (AGPL-3.0). No person is named here: a role at most.",
} as const;

export type TwinKey = keyof typeof twinEn;

/** The string for `key` with `{placeholders}` filled; an unknown placeholder stays visible rather than vanishing. */
export function t(key: TwinKey, vars: Readonly<Record<string, string>> = {}): string {
  return (twinEn[key] as string).replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole);
}
