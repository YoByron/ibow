/**
 * What an agent may propose to change, and what never moves except by a person's own hand (D-115). One table each, here;
 * the server applies a proposal through the same validated path as a person's change, and nothing applies without the
 * owner's approval. Pure: the shape of a change and the refusals; the values in force are the server's.
 */

import type { FlagDef, FlagValue } from "./flags.ts";

/** The levers a proposal may move. */
export const LEVERS = {
  flag: "An operations switch (`ops.*`, not UPI) or a look and menu switch (`features.*`)",
  availability: "An item on or off",
  count: "How many of an item are left today, or no limit",
  sections: "The table sections and their spots (rooms stay in spots.json)",
  routing: "Which station prepares a category",
} as const;
export type Lever = keyof typeof LEVERS;

/**
 * What never moves by a proposal, whoever makes it: refused in code before anything is stored. A person changes these
 * on their own screens (prices in the catalog, payment settings in the deployment, money on an order).
 */
export const NEVER = {
  price: "Prices: a person changes them in the catalog by hand",
  payment:
    "Payment settings (UPI, card, the payee, whether the counter takes payment first): the deployment's and a person's own",
  money: "Money records: payments, refunds, room settlements, orders",
  staff: "Anything about a named member of staff: their record, PIN, role or the sections given to them",
  install:
    "The install's system switches (AI analyst, retention, showcase): the admin's own hand; what is made public (the twin page): the owner's",
} as const;
export type Never = keyof typeof NEVER;

/** Flag keys that look like a lever but sit behind a never-lever. */
const NEVER_FLAGS: Readonly<Record<string, Never>> = {
  "ops.upi": "payment",
  "ops.counterFirst": "payment",
  "features.twinPage": "install",
};
/** Words a model or a person might use for a never-lever, so the refusal names the right row. */
const NEVER_WORDS: Readonly<Record<string, Never>> = {
  price: "price",
  prices: "price",
  payment: "payment",
  payments: "payment",
  upi: "payment",
  card: "payment",
  money: "money",
  refund: "money",
  order: "money",
  settlement: "money",
  staff: "staff",
  runner: "staff",
  runners: "staff",
  pin: "staff",
  install: "install",
  system: "install",
};

/** One change to one lever: `target` is a flag key, an item id, a category id, or `layout` for the sections. */
export interface Change {
  lever: Lever;
  target: string;
  to: unknown;
}

export type LeverErrorCode = "never_lever" | "bad_change";

export class LeverError extends Error {
  readonly code: LeverErrorCode;
  constructor(code: LeverErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "LeverError";
    this.code = code;
  }
}

/** What the install has, so a change can be checked against it. */
export interface LeverContext {
  flags: readonly FlagDef[];
  items: ReadonlySet<string>;
  categories: ReadonlySet<string>;
  stations: ReadonlySet<string>;
  /** Checks a flag's value (`checkFlag`). */
  checkFlag: (def: FlagDef, raw: unknown) => FlagValue;
  /** Checks a sections layout (the editor's own parser), throwing its own error. */
  /** Checks a layout and gives it back in the editor's form (new sections and spots with their ids), as stored. */
  checkSections: (raw: unknown) => unknown;
}

export const MAX_COUNT = 100000;

function refuse(row: Never, what: string): never {
  throw new LeverError("never_lever", `${what} is never proposed: ${NEVER[row]}`);
}

/**
 * A proposed change, checked: a lever from the table, a target the install has and a value the lever takes. A
 * never-lever is refused first, whatever else the change holds. Throws `LeverError` saying what was expected and found.
 */
export function parseChange(raw: unknown, ctx: LeverContext): Change {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new LeverError("bad_change", `expected a change {lever, target, to}, found ${JSON.stringify(raw)}`);
  }
  const r = raw as Record<string, unknown>;
  const lever = typeof r.lever === "string" ? r.lever.trim().toLowerCase() : r.lever;
  const target = typeof r.target === "string" ? r.target.trim() : r.target;
  const never = typeof lever === "string" ? NEVER_WORDS[lever] : undefined;
  if (never !== undefined) refuse(never, `lever ${JSON.stringify(lever)}`);
  if (typeof lever !== "string" || !(lever in LEVERS)) {
    throw new LeverError(
      "bad_change",
      `expected a lever, one of ${Object.keys(LEVERS).join(", ")}, found ${JSON.stringify(r.lever)}`,
    );
  }
  if (typeof target !== "string" || target === "") {
    throw new LeverError("bad_change", `${lever}: expected a target, found ${JSON.stringify(r.target)}`);
  }
  const bad = (expected: string): never => {
    throw new LeverError("bad_change", `${lever} ${target}: expected ${expected}, found ${JSON.stringify(r.to)}`);
  };
  switch (lever as Lever) {
    case "flag": {
      const row = NEVER_FLAGS[target];
      if (row !== undefined) refuse(row, `flag ${target}`);
      const def = ctx.flags.find((d) => d.key === target);
      if (def?.scope === "system") refuse("install", `flag ${target}`);
      if (def === undefined) {
        const allowed = ctx.flags.filter((d) => d.scope !== "system" && NEVER_FLAGS[d.key] === undefined);
        throw new LeverError(
          "bad_change",
          `flag: expected one of ${allowed.map((d) => d.key).join(", ")}, found ${JSON.stringify(target)}`,
        );
      }
      try {
        return { lever: "flag", target, to: ctx.checkFlag(def, r.to) };
      } catch (e) {
        throw new LeverError("bad_change", (e as Error).message.replace(/^\w+: /, ""));
      }
    }
    case "availability":
      if (!ctx.items.has(target))
        throw new LeverError("bad_change", `availability: expected an item id, found ${target}`);
      if (typeof r.to !== "boolean") bad("true or false");
      return { lever: "availability", target, to: r.to };
    case "count":
      if (!ctx.items.has(target)) throw new LeverError("bad_change", `count: expected an item id, found ${target}`);
      if (r.to !== null && (typeof r.to !== "number" || !Number.isInteger(r.to) || r.to < 0 || r.to > MAX_COUNT)) {
        bad(`a whole number from 0 to ${MAX_COUNT}, or null for no limit`);
      }
      return { lever: "count", target, to: r.to };
    case "sections":
      if (target !== "layout") throw new LeverError("bad_change", `sections: expected target layout, found ${target}`);
      try {
        // The editor's form, as the layout in force reads back, so a revert finds it unchanged.
        return { lever: "sections", target, to: ctx.checkSections(r.to) };
      } catch (e) {
        throw new LeverError("bad_change", `sections: ${(e as Error).message.replace(/^\w+: /, "")}`);
      }
    case "routing":
      if (!ctx.categories.has(target)) {
        throw new LeverError("bad_change", `routing: expected a category id, found ${target}`);
      }
      if (typeof r.to !== "string" || !ctx.stations.has(r.to)) bad("a station id");
      return { lever: "routing", target, to: r.to };
  }
}

/** The lever table and the never table as Markdown, for `docs/architecture.md` (a test keeps them equal). */
export function leverTableMarkdown(): string {
  return [
    "| Lever | May be proposed |",
    "|---|---|",
    ...Object.entries(LEVERS).map(([k, v]) => `| \`${k}\` | ${v} |`),
    "",
    "| Never proposed | Why |",
    "|---|---|",
    ...Object.entries(NEVER).map(([k, v]) => `| \`${k}\` | ${v} |`),
  ].join("\n");
}
