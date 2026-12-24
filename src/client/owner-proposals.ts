/**
 * The owner's Proposals tab (D-116): each change an agent or a manager proposed, in words, with its reason, evidence,
 * expiry and what reverting sets it back to; Approve and Reject while it waits, Revert once approved, and the measure
 * after 7 days; each one's rehearsal (before and after waits, how sure, on what log) and, once measured, the forecast
 * against what happened (D-127). Below, the menu's versions with a Restore for each older one (D-113). Text only through
 * the DOM helpers.
 */

import type { Change } from "../core/levers.ts";
import type { Pluralised } from "../core/plural.ts";
import type { Proposal } from "../core/proposals.ts";
import { api } from "./api.ts";
import { type Child, h } from "./dom.ts";
import type { ownerEn } from "./owner-strings.ts";
import { minutes, waitRows } from "./twin-view.ts";
import { button } from "./ui/button.ts";
import { badge } from "./ui/chip.ts";
import { waitBars } from "./ui/forecast.ts";

type T = (key: keyof typeof ownerEn, vars?: Record<string, string>) => string;
type TN = (key: Pluralised<typeof ownerEn>, count: number, vars?: Record<string, string>) => string;

interface Version {
  version: number;
  at: number;
  by: string;
  why?: string;
}

export interface ProposalsViewDeps {
  page: (...children: Child[]) => void;
  t: T;
  tn: TN;
  failureText: (e: unknown) => string;
  /** An item's or a category's name by id, or the id where it has none. */
  itemName: (id: string) => string;
  categoryName: (id: string) => string;
  when: (at: number) => string;
  /** Re-read the catalog after a change, so the other tabs show it. */
  refreshCatalog: () => Promise<void>;
  /** Whether this view is still the one on screen. */
  current: () => boolean;
}

const TONE = { proposed: "accent", approved: "ok", rejected: "gray", expired: "gray", reverted: "warn" } as const;

/** A proposal's state in words: each key named, so the strings check can see every one is used. */
function statusText(status: Proposal["status"], t: T): string {
  switch (status) {
    case "proposed":
      return t("propStatusProposed");
    case "approved":
      return t("propStatusApproved");
    case "rejected":
      return t("propStatusRejected");
    case "expired":
      return t("propStatusExpired");
    case "reverted":
      return t("propStatusReverted");
  }
}

/** A lever's value in words: on or off, a count, a station. */
/** Station names by id, read with the proposals; an id with no name reads as itself. */
let stationNames: ReadonlyMap<string, string> = new Map();
const stationName = (id: string): string => stationNames.get(id) ?? id;

function valueText(change: Change, value: unknown, t: T): string {
  if (typeof value === "boolean") return value ? t("propOn") : t("propOff");
  if (change.lever === "count") return value === null ? t("propNoLimit") : t("propLeft", { count: String(value) });
  if (change.lever === "sections") return t("propSections");
  if (change.lever === "routing" && typeof value === "string") return stationName(value);
  return String(value);
}

/** The change as one line the owner reads. */
export function changeText(change: Change, d: Pick<ProposalsViewDeps, "t" | "itemName" | "categoryName">): string {
  const value = valueText(change, change.to, d.t);
  switch (change.lever) {
    case "availability":
    case "count":
      return d.t("propItem", { name: d.itemName(change.target), value });
    case "flag":
      return d.t("propFlag", { key: change.target, value });
    case "routing":
      return d.t("propRouting", { category: d.categoryName(change.target), station: stationName(String(change.to)) });
    case "sections":
      return d.t("propSections");
  }
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const n = (x: number) => number.format(x);

/** A proposal's rehearsal: the waits as they are and with the change, how sure, and on what log; or why it wasn't. */
function rehearsalBlock(p: Proposal, t: T, tn: TN): Child {
  const r = p.rehearsal;
  if (r === undefined) return false;
  if (!r.rehearsed)
    return h("p", { class: "muted", "data-testid": `rehearsal-${p.id}` }, t("rehNot", { reason: r.reason }));
  const f = r.forecast;
  return h(
    "section",
    { class: "rehearsal", "data-testid": `rehearsal-${p.id}`, "aria-label": t("rehTitle") },
    h("h3", {}, t("rehTitle")),
    waitBars({
      legend: [t("rehNow"), t("rehWith")],
      rows: waitRows(f.before, f.after).map((w) => ({
        label: w.key === "p50" ? t("rehTypical") : t("rehLong"),
        beforePct: w.beforePct,
        afterPct: w.afterPct,
        value: t("rehFigure", { before: n(w.before), after: n(w.after) }),
      })),
    }),
    h(
      "p",
      { class: "muted" },
      tn("rehRange", f.seeds.length, {
        low: n(minutes(f.p90RangeMs[0])),
        high: n(minutes(f.p90RangeMs[1])),
        runs: n(f.seeds.length),
      }),
    ),
    h(
      "p",
      { class: "muted" },
      f.basis.calibrated
        ? tn("rehBasis", f.basis.days.length, { days: n(f.basis.days.length), tickets: n(f.basis.tickets) })
        : t("rehConfigOnly"),
    ),
    f.station !== undefined && h("p", { class: "muted" }, t("rehStation", { station: stationName(f.station) })),
  );
}

/** Once measured: the forecast against the log, long wait and items made, plainly. */
function measuredBlock(p: Proposal, t: T, tn: TN): Child {
  const m = p.measured;
  if (m === undefined) return false;
  const predicted = p.rehearsal?.rehearsed ? p.rehearsal.forecast.after : undefined;
  const rows = predicted === undefined ? [] : waitRows(predicted, m);
  return h(
    "section",
    { class: "rehearsal measured", "data-testid": `measured-${p.id}`, "aria-label": t("rehMeasuredTitle") },
    h("h3", {}, t("rehMeasuredTitle")),
    h("p", { class: "muted" }, tn("rehMeasuredDays", m.days.length, { days: n(m.days.length) })),
    rows.length > 0 &&
      waitBars({
        legend: [t("rehPredicted"), t("rehMeasured")],
        rows: rows.map((w) => ({
          label: w.key === "p50" ? t("rehTypical") : t("rehLong"),
          beforePct: w.beforePct,
          afterPct: w.afterPct,
          value: t("rehFigure", { before: n(w.before), after: n(w.after) }),
        })),
      }),
    h(
      "p",
      {},
      t("rehTickets", {
        predicted: predicted === undefined ? "–" : n(predicted.throughput),
        measured: n(m.throughput),
      }),
    ),
  );
}

export async function proposalsView(d: ProposalsViewDeps): Promise<void> {
  const { t } = d;
  const [list, versions, stations] = await Promise.all([
    api<{ proposals: (Proposal & { rollback: Change })[]; metrics: Record<string, string> }>("GET", "/api/proposals"),
    api<{ inForce: number; versions: Version[] }>("GET", "/api/config/catalog/versions"),
    api<{ stations: { id: string; name: string }[] }>("GET", "/api/stations"),
  ]);
  stationNames = new Map(stations.stations.map((st) => [st.id, st.name]));
  if (!d.current()) return;
  const error = h("p", { class: "error", role: "alert" });
  const redraw = () => void proposalsView(d).catch((e) => (error.textContent = d.failureText(e)));
  const act = (path: string) => async () => {
    error.textContent = "";
    try {
      await api("POST", path);
      await d.refreshCatalog();
      redraw();
    } catch (e) {
      error.textContent = d.failureText(e);
    }
  };
  const card = (p: Proposal & { rollback: Change }) =>
    h(
      "article",
      { class: "card proposal", "data-testid": `proposal-${p.id}`, "data-status": p.status },
      h(
        "p",
        { class: "row" },
        h("b", { class: "line-name" }, changeText(p.change, d)),
        badge(statusText(p.status, t), TONE[p.status]),
      ),
      h("p", {}, p.why),
      p.evidence.length > 0 &&
        h(
          "ul",
          { class: "plain muted", "aria-label": t("propEvidence") },
          ...p.evidence.map((e) => h("li", {}, `${e.label}: ${e.value}`)),
        ),
      h("p", { class: "muted" }, t("propBy", { by: p.by, when: d.when(p.at) })),
      rehearsalBlock(p, t, d.tn),
      measuredBlock(p, t, d.tn),
      p.status === "proposed" && h("p", { class: "muted" }, t("propExpires", { when: d.when(p.expiresAt) })),
      (p.status === "proposed" || p.status === "approved") &&
        h("p", { class: "muted" }, t("propUndo", { value: valueText(p.change, p.rollback.to, t) })),
      p.after !== undefined &&
        p.verdict !== undefined &&
        h(
          "p",
          {},
          t("propMeasured", {
            metric: list.metrics[p.metric] ?? p.metric,
            before: String(p.before ?? 0),
            after: String(p.after),
          }),
          " ",
          p.verdict === "worse"
            ? badge(t("propVerdictWorse"), "warn")
            : p.verdict === "better"
              ? badge(t("propVerdictBetter"), "ok")
              : badge(t("propVerdictSame"), "gray"),
        ),
      p.status === "proposed" &&
        h(
          "div",
          { class: "row actions" },
          button({ kind: "primary", onClick: act(`/api/proposals/${p.id}/approve`) }, t("propApprove")),
          button({ kind: "ghost", onClick: act(`/api/proposals/${p.id}/reject`) }, t("propReject")),
        ),
      p.status === "approved" &&
        h(
          "div",
          { class: "row actions" },
          button({ kind: "ghost", onClick: act(`/api/proposals/${p.id}/revert`) }, t("propRevert")),
        ),
    );
  const versionRow = (v: Version) =>
    h(
      "li",
      { class: "row", "data-testid": `catalog-version-${v.version}` },
      h(
        "span",
        { class: "line-name" },
        t("versionLine", { version: String(v.version), by: v.by, when: d.when(v.at) }),
        v.why === undefined ? "" : ` · ${v.why}`,
      ),
      v.version === versions.inForce
        ? badge(t("versionInForce"), "ok")
        : button(
            {
              kind: "ghost",
              small: true,
              onClick: async () => {
                error.textContent = "";
                try {
                  await api("POST", "/api/config/catalog/restore", { body: { version: v.version } });
                  await d.refreshCatalog();
                  redraw();
                } catch (e) {
                  error.textContent = d.failureText(e);
                }
              },
            },
            t("versionRestore"),
          ),
    );
  d.page(
    h("h2", {}, t("proposalsTitle")),
    h("p", { class: "hint" }, t("proposalsHint")),
    error,
    list.proposals.length === 0
      ? h("p", { class: "muted" }, t("proposalsNone"))
      : h("div", { class: "proposals" }, ...list.proposals.map(card)),
    h("h2", {}, t("versionsTitle")),
    h("p", { class: "hint" }, t("versionsHint")),
    h("ul", { class: "plain switches" }, ...versions.versions.map(versionRow)),
  );
}
