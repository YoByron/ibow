/** The twin's public timeline (D-126): built by code from proposals and the twin's notes, a role at most, no money. */

import { describe, expect, test } from "vitest";
import type { Forecast } from "../src/core/forecast.ts";
import type { Proposal } from "../src/core/proposals.ts";
import { buildTimeline, type TwinNote } from "../src/core/twin-timeline.ts";

const MIN = 60_000;
const DAY = 86_400_000;
const t0 = Date.UTC(2026, 11, 1, 6, 0);
const names = {
  item: (id: string) => ({ "masala-soda": "Masala Soda" })[id] ?? id,
  category: (id: string) => ({ snacks: "Snacks" })[id] ?? id,
  station: (id: string) => ({ kitchen: "Kitchen", tea: "Tea bar" })[id] ?? id,
};
const forecast: Forecast = {
  basis: {
    days: ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"],
    tickets: 2100,
    calibrated: true,
  },
  seeds: [1, 2, 3],
  station: "kitchen",
  before: { p50Ms: 6 * MIN, p90Ms: 12 * MIN, throughput: 300 },
  after: { p50Ms: 5 * MIN, p90Ms: 9 * MIN, throughput: 300 },
  p90RangeMs: [8.5 * MIN, 10 * MIN],
};
const base: Proposal = {
  id: 3,
  status: "proposed",
  at: t0,
  by: "twin",
  level: "owner",
  change: { lever: "routing", target: "snacks", to: "tea" },
  from: "kitchen",
  why: "Meera said the kitchen is slow",
  evidence: [{ key: "x", label: "Ordered today", value: "₹4,200" }],
  expiresAt: t0 + 3 * DAY,
  metric: "ordered",
  rehearsal: { rehearsed: true, forecast },
};

describe("the twin's timeline", () => {
  test("a rehearsed proposal, approved and measured, reads as four entries, newest first, with their figures", () => {
    const p: Proposal = {
      ...base,
      status: "approved",
      decidedAt: t0 + DAY,
      decidedBy: "owner",
      measured: {
        p50Ms: 5.5 * MIN,
        p90Ms: 9.5 * MIN,
        throughput: 2080,
        days: ["d1", "d2", "d3", "d4", "d5", "d6", "d7"],
      },
    };
    const notes: TwinNote[] = [
      { at: t0 - DAY, to: { text: "Snacks wait longest at the kitchen around 1 PM.", figures: { p90Min: 12 } } },
    ];
    const out = buildTimeline([p], notes, names, 50, t0 + 30 * DAY).entries;
    expect(out.map((e) => e.kind)).toEqual(["measured", "decided", "proposed", "noticed"]);
    const proposed = out.find((e) => e.kind === "proposed");
    expect(proposed?.text).toBe(
      "The twin proposed Snacks made at Tea bar. Rehearsed on 7 days and 2100 tickets: p90 wait from 12 to 9 min (8.5 to 10). Most affected: Kitchen.",
    );
    expect(proposed?.figures).toMatchObject({
      beforeP90Min: 12,
      afterP90Min: 9,
      beforeP50Min: 6,
      afterP50Min: 5,
      days: 7,
      tickets: 2100,
    });
    expect(out.find((e) => e.kind === "decided")?.text).toBe("The owner approved proposal 3: Snacks made at Tea bar.");
    const measured = out.find((e) => e.kind === "measured");
    expect(measured?.text).toBe(
      "Measured over 7 days after proposal 3: p90 wait 9.5 min against 9 predicted; 2,080 items made.",
    );
    expect(measured?.figures).toMatchObject({ measuredP90Min: 9.5, predictedP90Min: 9, throughput: 2080 });
    expect(measured?.at).toBeLessThanOrEqual(t0 + 30 * DAY);
    expect(out.every((e) => e.proposal === undefined || e.proposal === 3)).toBe(true);
  });

  test("no person, reason, evidence or money reaches it: a role at most", () => {
    const people: Proposal = {
      ...base,
      id: 4,
      by: "meera",
      level: "manager",
      status: "rejected",
      decidedAt: t0 + MIN,
      decidedBy: "owner",
    };
    const out = JSON.stringify(buildTimeline([people, base], [], names, 50, t0 + DAY).entries);
    expect(out).toContain("A manager proposed");
    for (const word of ["meera", "Meera", "₹", "4,200", "Ordered today", "kitchen is slow"])
      expect(out).not.toContain(word);
  });

  test("not rehearsed, expired and reverted proposals read plainly; an analyst and the 7-day measure are roles", () => {
    const flag: Proposal = {
      ...base,
      id: 5,
      by: "analyst",
      change: { lever: "flag", target: "features.featured", to: true },
      rehearsal: { rehearsed: false, reason: "a look switch moves no work" },
      status: "expired",
    };
    const reverted: Proposal = {
      ...base,
      id: 6,
      by: "measure",
      change: { lever: "availability", target: "masala-soda", to: false },
      status: "reverted",
      decidedAt: t0 + MIN,
      revertedAt: t0 + 2 * MIN,
      revertedBy: "owner",
    };
    delete reverted.rehearsal;
    const out = buildTimeline([flag, reverted], [], names, 50, t0 + 4 * DAY).entries;
    const text = out.map((e) => e.text);
    expect(text).toContain(
      "The analyst proposed the switch features.featured on. Not rehearsed: a look switch moves no work.",
    );
    expect(text).toContain("Proposal 5 expired without a decision.");
    expect(text).toContain("The 7-day measure proposed Masala Soda off the menu.");
    expect(text).toContain("The owner reverted proposal 6: Masala Soda off the menu, undone.");
    expect(out.find((e) => e.text.startsWith("Proposal 5"))?.at).toBe(base.expiresAt);
  });

  test("a malformed note is left out, figures must be finite numbers, text is capped, and the limit holds", () => {
    const notes: TwinNote[] = [
      { at: t0, to: "free text" },
      { at: t0 + 1, to: { text: 42 } },
      { at: t0 + 2, to: { text: "x".repeat(400), figures: { a: 1, b: Number.NaN, c: "2" } } },
      { at: t0 + 3, to: { text: "fine" } },
    ];
    const { entries: out, skipped } = buildTimeline([], notes, names, 50, t0 + DAY);
    expect(skipped).toBe(2);
    expect(out.map((e) => e.text.length)).toEqual([4, 280]);
    expect(out[1]?.figures).toEqual({ a: 1 });
    expect(buildTimeline([base, { ...base, id: 9 }], notes, names, 2, t0 + DAY).entries).toHaveLength(2);
  });
});
