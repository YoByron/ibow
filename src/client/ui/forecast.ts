import { h } from "../dom.ts";

export interface BarRow {
  label: string;
  /** Widths in whole percent of the longest; set through the CSSOM, which the strict policy allows. */
  beforePct: number;
  afterPct: number;
  /** The figures in words: "12 → 9 min". */
  value: string;
}

/**
 * Two waits side by side per row, the first quiet and the second in the primary colour, with a legend: a rehearsal's
 * before and after, or a forecast against what was measured (D-127). Text carries every figure, so the bars are extra.
 */
export function waitBars(o: {
  rows: readonly BarRow[];
  legend: readonly [string, string];
  testid?: string;
}): HTMLElement {
  const bar = (cls: string, pct: number) => {
    const el = h("i", { class: cls });
    el.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    return el;
  };
  return h(
    "div",
    { class: "wbars", "data-testid": o.testid },
    h(
      "p",
      { class: "wkey", "aria-hidden": "true" },
      h("span", { class: "k0" }, o.legend[0]),
      h("span", { class: "k1" }, o.legend[1]),
    ),
    ...o.rows.map((r) =>
      h(
        "div",
        { class: "wrow" },
        h("span", { class: "wl" }, r.label),
        h("span", { class: "wtr", "aria-hidden": "true" }, bar("w0", r.beforePct), bar("w1", r.afterPct)),
        h("b", { class: "wv" }, r.value),
      ),
    ),
  );
}
