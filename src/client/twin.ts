/**
 * The twin's public page at `/twin` (D-125): its story, what it noticed, what was proposed, what the rehearsal predicted
 * and what was measured (`GET /api/twin/timeline`, D-126), and the latest simulated season against the pass mark (the
 * static `/twin/season.json`, D-127). Read only, no session; the look is the install's theme. Text only through the DOM
 * helpers.
 */

import type { SeasonReport, TimelineEntry, TimelineKind } from "../core/forecast.ts";
import { api } from "./api.ts";
import { type Child, h, mount } from "./dom.ts";
import { t } from "./twin-strings.ts";
import { parseSeason, seasonRows, type Way, waitRows } from "./twin-view.ts";
import { button } from "./ui/button.ts";
import { badge } from "./ui/chip.ts";
import { type BarRow, waitBars } from "./ui/forecast.ts";
import { appHeader } from "./ui/header.ts";
import { icon } from "./ui/icon.ts";
import { stat } from "./ui/stat.ts";
import { FALLBACK, initMode, loadThemeInfo, type ThemeInfo } from "./ui/theme-client.ts";

const root = document.getElementById("app") as HTMLElement;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 1,
  signDisplay: "exceptZero",
});
const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const n = (x: number) => number.format(x);
const MIN = 60_000;

const KIND_ICON: Readonly<Record<TimelineKind, string>> = {
  noticed: "magnifying_glass_tilted_left",
  proposed: "thinking_face",
  decided: "check_mark_button",
  measured: "stopwatch",
  reverted: "counterclockwise_arrows_button",
};

/** Each kind in words: each key named, so the strings check can see every one is used. */
function kindText(kind: TimelineKind): string {
  switch (kind) {
    case "noticed":
      return t("kindNoticed");
    case "proposed":
      return t("kindProposed");
    case "decided":
      return t("kindDecided");
    case "measured":
      return t("kindMeasured");
    case "reverted":
      return t("kindReverted");
  }
}

function wayText(way: Way): string {
  return way === "none" ? t("wayNone") : way === "baseline" ? t("wayBaseline") : t("wayAgent");
}

/** The bars an entry's figures allow: a rehearsal's before and after, or a forecast against what was measured. */
function entryFigure(e: TimelineEntry): Child {
  const f = e.figures ?? {};
  const ms = (k: string) => (f[k] ?? 0) * MIN;
  if (e.kind === "proposed" && f.beforeP90Min !== undefined && f.afterP90Min !== undefined) {
    const rows = waitRows(
      { p50Ms: ms("beforeP50Min"), p90Ms: ms("beforeP90Min"), throughput: 0 },
      { p50Ms: ms("afterP50Min"), p90Ms: ms("afterP90Min"), throughput: 0 },
    );
    return waitBars({
      legend: [t("before"), t("after")],
      rows: rows.map(
        (w): BarRow => ({
          label: w.key === "p50" ? t("typical") : t("long"),
          beforePct: w.beforePct,
          afterPct: w.afterPct,
          value: t("figure", { before: n(w.before), after: n(w.after) }),
        }),
      ),
    });
  }
  if (e.kind === "measured" && f.predictedP90Min !== undefined && f.measuredP90Min !== undefined) {
    const longest = Math.max(f.predictedP90Min, f.measuredP90Min) || 1;
    return waitBars({
      legend: [t("predicted"), t("measured")],
      rows: [
        {
          label: t("long"),
          beforePct: Math.round((f.predictedP90Min / longest) * 100),
          afterPct: Math.round((f.measuredP90Min / longest) * 100),
          value: t("figure", { before: n(f.predictedP90Min), after: n(f.measuredP90Min) }),
        },
      ],
    });
  }
  return false;
}

function timelineSection(entries: readonly TimelineEntry[]): HTMLElement {
  return h(
    "section",
    { class: "twin-sec", "aria-labelledby": "tl-h" },
    h("h2", { id: "tl-h" }, icon("chart_increasing"), t("timelineTitle")),
    entries.length === 0
      ? h("p", { class: "card muted" }, t("timelineNone"))
      : h(
          "ol",
          { class: "twin-tl" },
          ...entries.map((e) =>
            h(
              "li",
              { class: "card", "data-kind": e.kind, "data-testid": "twin-entry" },
              h(
                "p",
                { class: "tl-top" },
                h("span", { class: "tl-ic" }, icon(KIND_ICON[e.kind])),
                h("b", {}, kindText(e.kind)),
                h("time", { datetime: new Date(e.at).toISOString() }, when.format(e.at)),
              ),
              h("p", { class: "tl-text" }, e.text),
              entryFigure(e),
            ),
          ),
        ),
  );
}

/** A bottleneck kind as the page names it; an unknown kind reads as "Other". */
function kindLabel(kind: string): string {
  switch (kind) {
    case "misrouted":
      return t("bottleneckMisrouted");
    case "short-staffed":
      return t("bottleneckShortStaffed");
    case "surge":
      return t("bottleneckSurge");
    default:
      return t("bottleneckOther");
  }
}

function seasonSection(report: SeasonReport | undefined): HTMLElement {
  if (report === undefined) {
    return h(
      "section",
      { class: "twin-sec", "aria-labelledby": "season-h", "data-testid": "season" },
      h("h2", { id: "season-h" }, icon("chequered_flag"), t("seasonTitle")),
      h("p", { class: "card muted" }, t("seasonNone")),
    );
  }
  const s = report.summary;
  return h(
    "section",
    { class: "twin-sec", "aria-labelledby": "season-h", "data-testid": "season" },
    h("h2", { id: "season-h" }, icon("chequered_flag"), t("seasonTitle")),
    h(
      "div",
      { class: "card season" },
      h(
        "p",
        { class: "season-top" },
        report.pass ? badge(t("seasonPass"), "ok") : badge(t("seasonFail"), "warn"),
        h(
          "span",
          { class: "muted" },
          t("seasonMeta", { sample: report.sample, days: n(report.days), seeds: n(report.seeds.length) }),
        ),
      ),
      h("p", {}, t("seasonMark")),
      h("p", { class: "muted" }, report.heldOut === true ? t("seasonHeldOut") : t("seasonBuilt")),
      h(
        "div",
        { class: "season-stats" },
        stat({
          label: t("seasonLong"),
          value: percent.format(s.p90Change),
          tone: s.p90Change <= -0.15 ? "ok" : "warn",
        }),
        stat({
          label: t("seasonThroughput"),
          value: percent.format(s.throughputChange),
          tone: s.throughputChange >= 0 ? "ok" : "warn",
        }),
        ...(s.baselineP90Change === undefined
          ? []
          : [
              stat({
                label: t("seasonBaseline"),
                value: percent.format(s.baselineP90Change),
                // Longer waits under the rule read as a warning, whatever the twin did.
                tone: s.baselineP90Change <= 0 ? "ok" : "warn",
              }),
            ]),
        stat({
          label: t("seasonBeats"),
          value: t("seasonBeatsValue", { n: n(s.agentBeatsBaseline), of: n(s.of) }),
          tone: s.agentBeatsBaseline === s.of ? "ok" : "warn",
        }),
      ),
      s.byKind !== undefined &&
        h(
          "div",
          { class: "by-kind", "data-testid": "by-kind" },
          h("h3", {}, t("byKindTitle")),
          h(
            "ul",
            {},
            ...Object.entries(s.byKind).map(([kind, v]) =>
              h(
                "li",
                {},
                h("b", {}, kindLabel(kind)),
                h(
                  "span",
                  { class: "muted" },
                  t("byKindRow", {
                    of: n(v.of),
                    twin: percent.format(v.p90Change),
                    baseline: percent.format(v.baselineP90Change),
                  }),
                ),
              ),
            ),
          ),
        ),
      h("p", { class: "hint" }, t("seasonHint")),
    ),
    ...seasonRows(report).map((row) =>
      h(
        "article",
        { class: "card scenario", "data-testid": "scenario" },
        h("h3", {}, row.id),
        h("p", { class: "muted" }, t("scenarioBottleneck", { station: row.bottleneck })),
        h(
          "ul",
          { class: "ways" },
          ...row.ways.map((w) =>
            h(
              "li",
              { class: w.way === "agent" && row.agentBest ? "best" : "", "data-way": w.way },
              h("b", {}, wayText(w.way)),
              h(
                "span",
                {},
                t("wayFigures", {
                  p90: n(w.p90),
                  change: percent.format(w.p90Change / 100),
                  units: n(w.throughput),
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/** The season report, or undefined when none is published (a 404) or it doesn't hold the shape. */
async function loadSeason(): Promise<SeasonReport | undefined> {
  try {
    const res = await fetch("/twin/season.json", { cache: "no-cache" });
    return res.ok ? parseSeason(await res.json()) : undefined;
  } catch {
    return undefined;
  }
}

async function start(): Promise<void> {
  initMode();
  let theme: ThemeInfo = FALLBACK;
  let name = "";
  try {
    theme = await loadThemeInfo();
    name = (await api<{ business: { name: string } }>("GET", "/api/catalog")).business.name;
    document.title = `${t("title")} · ${name}`;
  } catch {
    // The page reads without the business's name; the default look stands.
  }
  const header = appHeader({ title: t("title"), subtitle: name, style: theme.header.style, logo: theme.logo });
  try {
    const [timeline, season] = await Promise.all([
      api<{ entries: TimelineEntry[] }>("GET", "/api/twin/timeline"),
      loadSeason(),
    ]);
    mount(
      root,
      header,
      h(
        "main",
        { class: "twin-main" },
        h("p", { class: "lead" }, t("lead")),
        seasonSection(season),
        timelineSection(timeline.entries),
        h("p", { class: "foot muted" }, t("foot")),
      ),
    );
  } catch {
    mount(
      root,
      header,
      h(
        "main",
        { class: "twin-main" },
        h("p", { class: "error", role: "alert" }, t("failed")),
        button({ kind: "primary", onClick: () => void start() }, t("retry")),
      ),
    );
  }
}

void start();
