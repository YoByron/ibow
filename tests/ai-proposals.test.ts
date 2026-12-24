/**
 * The analyst proposes (D-117), against a fake model: proposal lines come out of the answer; a reason with an unbacked
 * number, or with no figure cited, is refused with why; a backed one is kept with the figures it cites.
 */

import { describe, expect, test } from "vitest";
import { ANALYST_SYSTEM, type AnalystContext, analystPrompt, ask, PROPOSING_SYSTEM } from "../src/ai/analyst.ts";
import type { ChatModel } from "../src/ai/model.ts";
import { MAX_PROPOSALS, readProposals } from "../src/ai/proposals.ts";

const ctx: AnalystContext = {
  currency: "INR",
  timeZone: "Asia/Kolkata",
  asOf: "2026-12-23 19:15",
  figures: [
    { key: "today.orders", label: "Orders placed today", value: "212", unit: "orders", date: "2026-12-23" },
    {
      key: "today.mostOrdered.1",
      label: "Most ordered today, rank 1: Masala Soda (units)",
      value: "48",
      unit: "units",
      item: "Masala Soda",
    },
  ],
};

const fake = (reply: string): ChatModel => ({ complete: async () => reply });

describe("readProposals", () => {
  test("a reason backed by the figure it cites is kept, and the line leaves the answer", () => {
    const r = readProposals(
      'Masala Soda led today with 48 units [today.mostOrdered.1].\nPROPOSE {"lever":"count","target":"Masala Soda","to":60,"why":"Masala Soda sold 48 units today [today.mostOrdered.1]."}',
      ctx,
    );
    expect(r.text).toBe("Masala Soda led today with 48 units [today.mostOrdered.1].");
    expect(r.refused).toEqual([]);
    expect(r.proposals).toEqual([
      {
        change: { lever: "count", target: "Masala Soda", to: 60 },
        why: "Masala Soda sold 48 units today [today.mostOrdered.1].",
        evidence: [{ key: "today.mostOrdered.1", label: ctx.figures[1]?.label, value: "48" }],
      },
    ]);
  });

  test("a reason with an unbacked number is refused, saying which number", () => {
    const r = readProposals(
      'PROPOSE {"lever":"availability","target":"Masala Soda","to":false,"why":"Masala Soda sold 90 units today [today.mostOrdered.1]."}',
      ctx,
    );
    expect(r.proposals).toEqual([]);
    expect(r.refused).toEqual([
      expect.objectContaining({
        reason: "expected every number in the reason backed by a figure it cites, found unbacked 90",
      }),
    ]);
  });

  test("no figure cited, no JSON, too many: each refused with its reason", () => {
    const line = (why: string) => `PROPOSE {"lever":"flag","target":"ops.messages","to":false,"why":"${why}"}`;
    const r = readProposals(
      [
        line("Guests message too much."),
        "PROPOSE switch soda off",
        ...Array.from({ length: MAX_PROPOSALS + 1 }, () => line("Busy day [today.orders].")),
      ].join("\n"),
      ctx,
    );
    expect(r.proposals).toHaveLength(MAX_PROPOSALS);
    expect(r.refused.map((x) => x.reason)).toEqual([
      "expected a reason that cites at least one figure as [key], found none cited",
      "expected a JSON object after PROPOSE, found something that does not parse",
      `expected at most ${MAX_PROPOSALS} proposals per answer, found more`,
    ]);
  });
});

describe("ask", () => {
  test("only a request for proposals tells the model how to propose, and what never to", async () => {
    expect(ANALYST_SYSTEM).not.toMatch(/PROPOSE/);
    expect(PROPOSING_SYSTEM.startsWith(ANALYST_SYSTEM)).toBe(true);
    expect(PROPOSING_SYSTEM).toMatch(/Never prices, payments, money or staff/);
    // The rule adds under 400 characters to the fixture prompt's 5 KB (tests/ai-analyst).
    expect(PROPOSING_SYSTEM.length - ANALYST_SYSTEM.length).toBeLessThan(400);
    const seen: string[] = [];
    const model: ChatModel = {
      complete: async (r) => {
        seen.push(r.system);
        return "Fine [today.orders].";
      },
    };
    await ask(model, "q", ctx);
    await ask(model, "q", ctx, { propose: true });
    expect(seen).toEqual([ANALYST_SYSTEM, PROPOSING_SYSTEM]);
    expect(analystPrompt("q", ctx)).not.toMatch(/PROPOSE/);
  });

  test("the answer comes back checked, with its proposals apart", async () => {
    const a = await ask(
      fake(
        'We had 212 orders [today.orders].\nPROPOSE {"lever":"count","target":"Masala Soda","to":60,"why":"It sold 999 units [today.mostOrdered.1]."}',
      ),
      "Should I stock more soda?",
      ctx,
    );
    expect(a.text).toBe("We had 212 orders [today.orders].");
    expect(a.grounded).toBe(true);
    expect(a.proposals).toEqual([]);
    expect(a.refused[0]?.reason).toMatch(/found unbacked 999/);
  });

  test("unasked, even a backed proposal is refused and none comes back (D-117)", async () => {
    const reply =
      'Soda leads [today.mostOrdered.1].\nPROPOSE {"lever":"count","target":"Masala Soda","to":60,"why":"It sold 48 units [today.mostOrdered.1]."}';
    const unasked = await ask(fake(reply), "q", ctx);
    expect(unasked.proposals).toEqual([]);
    expect(unasked.refused[0]?.reason).toMatch(/expected proposals only when the owner asks for them/);
    const asked = await ask(fake(reply), "q", ctx, { propose: true });
    expect(asked.proposals).toHaveLength(1);
    expect(asked.refused).toEqual([]);
  });
});
