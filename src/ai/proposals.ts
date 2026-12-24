/**
 * The analyst proposes (D-117): beside its answer the model may add a few `PROPOSE {json}` lines, each a change to one
 * lever and a reason citing figures. Code reads them, checks every number in the reason against the figures it cites
 * (the D-027 rule, `checkAnswer`) and keeps only those with at least one figure and nothing unbacked; the lever and its
 * value are checked by the server against the levers table (`parseChange`). The model never applies anything.
 */

import type { Evidence } from "../core/proposals.ts";
import type { AnalystContext } from "./analyst.ts";
import { checkAnswer } from "./grounding.ts";

/** At most this many proposals per answer are read; more are refused. */
export const MAX_PROPOSALS = 2;
const LINE = /^\s*PROPOSE\s+(.*)$/;

/** The rule added when the owner asks for proposals: one compact line, so the prompt stays within a small model's context. */
export const PROPOSE_RULE =
  '6. If a change would clearly help, end with at most 2 lines: PROPOSE {"lever":"availability","target":"<item name>","to":false,"why":"<reason citing [key]>"}. Levers: availability (true/false), count (whole number left today, or null), flag (ops.messages, ops.sections, features.<name>). Never prices, payments, money or staff.';

/** A proposal the model made whose reason is backed: the raw change, the reason and the figures it cites. */
export interface ReadProposal {
  change: { lever: unknown; target: unknown; to: unknown };
  why: string;
  evidence: Evidence[];
}

export interface Refused {
  /** The line as the model wrote it, cut to 200 characters. */
  line: string;
  reason: string;
}

/** The answer without its proposal lines, the proposals whose reasons hold up, and the refused ones with why. */
export function readProposals(
  reply: string,
  ctx: AnalystContext,
): { text: string; proposals: ReadProposal[]; refused: Refused[] } {
  const kept: string[] = [];
  const proposals: ReadProposal[] = [];
  const refused: Refused[] = [];
  for (const line of reply.split("\n")) {
    const m = LINE.exec(line);
    if (m === null) {
      kept.push(line);
      continue;
    }
    const refuse = (reason: string) => refused.push({ line: line.trim().slice(0, 200), reason });
    if (proposals.length >= MAX_PROPOSALS) {
      refuse(`expected at most ${MAX_PROPOSALS} proposals per answer, found more`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(m[1] as string);
    } catch {
      refuse("expected a JSON object after PROPOSE, found something that does not parse");
      continue;
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      refuse("expected a JSON object after PROPOSE, found something else");
      continue;
    }
    const r = raw as Record<string, unknown>;
    if (typeof r.why !== "string" || r.why.trim() === "") {
      refuse("expected a reason (why) citing figures, found none");
      continue;
    }
    const check = checkAnswer(r.why, ctx);
    if (check.figures.length === 0) {
      refuse("expected a reason that cites at least one figure as [key], found none cited");
      continue;
    }
    if (!check.grounded) {
      refuse(
        `expected every number in the reason backed by a figure it cites, found unbacked ${check.unverified.join(", ")}`,
      );
      continue;
    }
    proposals.push({
      change: { lever: r.lever, target: r.target, to: r.to },
      why: r.why.trim(),
      evidence: check.figures.map(({ key, label, value }) => ({ key, label, value })),
    });
  }
  return { text: kept.join("\n").trim(), proposals, refused };
}
