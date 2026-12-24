/** The levers table (D-115): what a proposal may change, and what never moves except by a person's own hand. */

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { checkFlag, lookFlags, OPS_FLAGS, SYSTEM_FLAGS } from "../src/core/flags.ts";
import { type LeverContext, LeverError, leverTableMarkdown, NEVER, parseChange } from "../src/core/levers.ts";
import { DEFAULT_THEME } from "../src/core/theme.ts";

const ctx: LeverContext = {
  flags: [...lookFlags(DEFAULT_THEME.features), ...OPS_FLAGS, ...SYSTEM_FLAGS],
  items: new Set(["masala-soda", "house-special-chai"]),
  categories: new Set(["tea", "snacks"]),
  stations: new Set(["tea", "kitchen"]),
  checkFlag,
  checkSections: (raw) => {
    if (!Array.isArray(raw)) throw new Error("bad_sections: expected an array of sections, found something else");
    return raw;
  },
};

function refusal(raw: unknown): LeverError {
  try {
    parseChange(raw, ctx);
  } catch (e) {
    if (e instanceof LeverError) return e;
    throw e;
  }
  throw new Error("expected a refusal, found none");
}

describe("parseChange", () => {
  test("each allowed lever takes its own target and value", () => {
    expect(parseChange({ lever: "flag", target: "ops.messages", to: false }, ctx)).toEqual({
      lever: "flag",
      target: "ops.messages",
      to: false,
    });
    expect(parseChange({ lever: "flag", target: "features.featured", to: false }, ctx).to).toBe(false);
    expect(parseChange({ lever: "availability", target: "masala-soda", to: false }, ctx).lever).toBe("availability");
    expect(parseChange({ lever: "count", target: "masala-soda", to: 20 }, ctx).to).toBe(20);
    expect(parseChange({ lever: "count", target: "masala-soda", to: null }, ctx).to).toBe(null);
    expect(parseChange({ lever: "routing", target: "snacks", to: "tea" }, ctx).to).toBe("tea");
    expect(parseChange({ lever: "sections", target: "layout", to: [] }, ctx).lever).toBe("sections");
  });

  test("a never-lever is refused, naming its row of the never table", () => {
    for (const lever of ["price", "payment", "refund", "staff", "runner", "money"]) {
      const e = refusal({ lever, target: "masala-soda", to: 1 });
      expect(e.code).toBe("never_lever");
    }
    expect(refusal({ lever: "price", target: "masala-soda", to: 1 }).message).toContain(NEVER.price);
    expect(refusal({ lever: "runner", target: "garden", to: "asha" }).message).toContain(NEVER.staff);
    // UPI is a payment setting, the system switches are the admin's: both refused though they are flags.
    expect(refusal({ lever: "flag", target: "ops.upi", to: false }).message).toContain(NEVER.payment);
    // Whether the counter takes payment before the kitchen starts is a person's call at the counter.
    expect(refusal({ lever: "flag", target: "ops.counterFirst", to: true }).message).toContain(NEVER.payment);
    for (const key of ["ai", "retentionDays", "showcase"]) {
      expect(refusal({ lever: "flag", target: key, to: false }).code).toBe("never_lever");
    }
  });

  test("a bad change says what was expected and what was found", () => {
    expect(refusal({ lever: "colour", target: "x", to: 1 }).message).toMatch(
      /expected a lever, one of flag, availability, count, sections, routing, found "colour"/,
    );
    expect(refusal({ lever: "availability", target: "nope", to: false }).message).toMatch(
      /expected an item id, found nope/,
    );
    expect(refusal({ lever: "count", target: "masala-soda", to: -1 }).message).toMatch(
      /expected a whole number from 0 to 100000, or null for no limit, found -1/,
    );
    expect(refusal({ lever: "flag", target: "ops.messages", to: "yes" }).message).toMatch(/expected true or false/);
    expect(refusal({ lever: "routing", target: "snacks", to: "bar" }).message).toMatch(/expected a station id/);
    expect(refusal({ lever: "sections", target: "layout", to: {} }).message).toMatch(/expected an array of sections/);
    expect(refusal("off").code).toBe("bad_change");
  });
});

test("docs/architecture.md carries the same lever and never tables, word for word", () => {
  const docs = readFileSync(new URL("../docs/architecture.md", import.meta.url), "utf8");
  const [, between] = /<!-- levers:start -->\n([\s\S]*?)\n<!-- levers:end -->/.exec(docs) ?? [];
  expect(between).toBe(leverTableMarkdown());
});
