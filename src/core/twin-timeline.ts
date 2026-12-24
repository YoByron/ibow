/**
 * The twin's public timeline (D-126): what it noticed, what was proposed and by which role, what the rehearsal predicted,
 * what the owner decided and what was measured. Built by code from the proposals and the audit rows of kind `twin`, each
 * sentence from a template and its figures. Public, so it names no person (a role at most), never quotes a reason or the
 * evidence (either may name someone or hold money), and carries no money figure. Pure.
 */

import type { TimelineEntry } from "./forecast.ts";
import type { Change } from "./levers.ts";
import { MEASURE_DAYS, type Proposal } from "./proposals.ts";

const DAY_MS = 86_400_000;
/** A note's sentence is the twin's own, built by code; still capped, as it reaches a public page. */
export const MAX_NOTE = 280;
export const TIMELINE_DEFAULT = 50;
export const TIMELINE_MAX = 100;

/** An audit row of kind `twin`: `to` should be `{ text, figures }`, checked here, as the row is stored JSON. */
export interface TwinNote {
  at: number;
  to: unknown;
  proposal?: number;
}

/** Display names of what a change touches; item, category and station names are on the public menu already. */
export interface TimelineNames {
  item(id: string): string;
  category(id: string): string;
  station(id: string): string;
}

/** Minutes with at most one decimal, from ms. */
export const minutes = (ms: number): number => Math.round(ms / 6_000) / 10;

/** Who proposed, as a role: a person's id never appears. */
function proposer(p: Proposal): string {
  if (p.by === "twin") return "The twin";
  if (p.by === "analyst") return "The analyst";
  if (p.by === "measure") return "The 7-day measure";
  switch (p.level) {
    case "owner":
      return "The owner";
    case "manager":
      return "A manager";
    case "admin":
      return "The admin";
    case "staff":
      return "A member of staff";
  }
}

function changeText(c: Change, names: TimelineNames): string {
  switch (c.lever) {
    case "availability":
      return `${names.item(c.target)} ${c.to === false ? "off the menu" : "back on the menu"}`;
    case "count":
      return c.to === null
        ? `no limit on ${names.item(c.target)}`
        : `${names.item(c.target)} limited to ${String(c.to)} today`;
    case "flag":
      return `the switch ${c.target} ${c.to === true ? "on" : c.to === false ? "off" : String(c.to)}`;
    case "routing":
      return `${names.category(c.target)} made at ${names.station(String(c.to))}`;
    case "sections":
      return "new table sections";
  }
}

function proposedEntry(p: Proposal, names: TimelineNames): TimelineEntry {
  const what = `${proposer(p)} proposed ${changeText(p.change, names)}.`;
  const r = p.rehearsal;
  if (r === undefined) return { at: p.at, kind: "proposed", proposal: p.id, text: what };
  if (!r.rehearsed) {
    return {
      at: p.at,
      kind: "proposed",
      proposal: p.id,
      text: `${what} Not rehearsed: ${r.reason.slice(0, MAX_NOTE)}.`,
    };
  }
  const f = r.forecast;
  const figures: Record<string, number> = {
    beforeP50Min: minutes(f.before.p50Ms),
    beforeP90Min: minutes(f.before.p90Ms),
    afterP50Min: minutes(f.after.p50Ms),
    afterP90Min: minutes(f.after.p90Ms),
    p90LowMin: minutes(f.p90RangeMs[0]),
    p90HighMin: minutes(f.p90RangeMs[1]),
    beforeThroughput: f.before.throughput,
    afterThroughput: f.after.throughput,
    days: f.basis.days.length,
    tickets: f.basis.tickets,
  };
  const basis = f.basis.calibrated
    ? `Rehearsed on ${figures.days} days and ${figures.tickets} tickets`
    : "Rehearsed on the config only";
  const station = f.station === undefined ? "" : ` Most affected: ${names.station(f.station)}.`;
  return {
    at: p.at,
    kind: "proposed",
    proposal: p.id,
    text: `${what} ${basis}: p90 wait from ${figures.beforeP90Min} to ${figures.afterP90Min} min (${figures.p90LowMin} to ${figures.p90HighMin}).${station}`,
    figures,
  };
}

function proposalEntries(p: Proposal, names: TimelineNames, now: number): TimelineEntry[] {
  const out = [proposedEntry(p, names)];
  const what = changeText(p.change, names);
  if (p.status === "expired") {
    out.push({
      at: p.expiresAt,
      kind: "decided",
      proposal: p.id,
      text: `Proposal ${p.id} expired without a decision.`,
    });
  } else if (p.decidedAt !== undefined && p.status !== "proposed") {
    // Only the owner approves or rejects (D-116), so the role is known without reading who.
    const verb = p.status === "rejected" ? "rejected" : "approved";
    out.push({
      at: p.decidedAt,
      kind: "decided",
      proposal: p.id,
      text: `The owner ${verb} proposal ${p.id}: ${what}.`,
    });
  }
  if (p.measured !== undefined && p.decidedAt !== undefined) {
    const m = p.measured;
    const figures: Record<string, number> = {
      measuredP50Min: minutes(m.p50Ms),
      measuredP90Min: minutes(m.p90Ms),
      throughput: m.throughput,
      days: m.days.length,
    };
    let predicted = "";
    if (p.rehearsal?.rehearsed) {
      figures.predictedP90Min = minutes(p.rehearsal.forecast.after.p90Ms);
      figures.predictedThroughput = p.rehearsal.forecast.after.throughput;
      predicted = ` against ${figures.predictedP90Min} predicted`;
    }
    // The measure has no time of its own: it is due the day after its last measured day.
    const at = Math.min(now, p.decidedAt + ((m.days.length || MEASURE_DAYS) + 1) * DAY_MS);
    out.push({
      at,
      kind: "measured",
      proposal: p.id,
      text: `Measured over ${figures.days} days after proposal ${p.id}: p90 wait ${figures.measuredP90Min} min${predicted}; ${m.throughput.toLocaleString("en")} items made.`,
      figures,
    });
  }
  if (p.status === "reverted" && p.revertedAt !== undefined) {
    out.push({
      at: p.revertedAt,
      kind: "reverted",
      proposal: p.id,
      text: `The owner reverted proposal ${p.id}: ${what}, undone.`,
    });
  }
  return out;
}

/** A note's entry, or undefined for a row that isn't `{ text, figures? }`; figures keep only finite numbers. */
function noteEntry(n: TwinNote): TimelineEntry | undefined {
  const to = n.to as { text?: unknown; figures?: unknown } | null;
  if (typeof to !== "object" || to === null || typeof to.text !== "string" || to.text.trim() === "") return undefined;
  const entry: TimelineEntry = { at: n.at, kind: "noticed", text: to.text.trim().slice(0, MAX_NOTE) };
  if (n.proposal !== undefined) entry.proposal = n.proposal;
  if (typeof to.figures === "object" && to.figures !== null) {
    const figures = Object.fromEntries(
      Object.entries(to.figures).filter(
        (e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]),
      ),
    );
    if (Object.keys(figures).length > 0) entry.figures = figures;
  }
  return entry;
}

/** The newest `limit` entries, newest first. Malformed notes are left out and counted in `skipped`. */
export function buildTimeline(
  proposals: readonly Proposal[],
  notes: readonly TwinNote[],
  names: TimelineNames,
  limit: number,
  now: number,
): { entries: TimelineEntry[]; skipped: number } {
  const entries = proposals.flatMap((p) => proposalEntries(p, names, now));
  let skipped = 0;
  for (const n of notes) {
    const e = noteEntry(n);
    if (e === undefined) skipped++;
    else entries.push(e);
  }
  return { entries: entries.sort((a, b) => b.at - a.at).slice(0, limit), skipped };
}
