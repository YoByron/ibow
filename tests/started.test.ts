/** M18: a line records when work on it starts, once, and the time never moves back. */

import { describe, expect, test } from "vitest";
import { type Config, loadConfig } from "../src/core/config.ts";
import {
  advanceStatus,
  createOrder,
  markReady,
  markServed,
  markStarted,
  OrderError,
  undoStatus,
  unmarkReady,
} from "../src/core/orders.ts";
import { customerView, stationView } from "../src/core/views.ts";

const config: Config = loadConfig({
  business: { name: "Business", currency: "INR", timeZone: "Asia/Kolkata" },
  catalog: {
    categories: [
      { id: "hot", name: "Hot", items: [{ id: "chai", name: "Chai", price: 2000 }] },
      { id: "food", name: "Food", items: [{ id: "momos", name: "Momos", price: 8050 }] },
    ],
  },
  stations: [
    { id: "tea", name: "Tea", categories: ["hot"], speak: true, print: null },
    { id: "kitchen", name: "Kitchen", categories: ["food"], speak: true, print: null },
  ],
});

const t0 = Date.UTC(2026, 11, 23, 9, 0);

const order = () =>
  createOrder(config, {
    id: "o1",
    token: "23-001",
    now: t0,
    lines: [
      { itemId: "chai", qty: 2 },
      { itemId: "momos", qty: 1 },
    ],
  });

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof OrderError) return e.code;
    throw e;
  }
  throw new Error("expected an OrderError");
}

describe("line started", () => {
  test("a station's tap sets startedAt on its own lines only, and the order is being prepared", () => {
    const o = markStarted(order(), "tea", [0], t0 + 30_000);
    expect(o.lines[0]?.startedAt).toBe(t0 + 30_000);
    expect(o.lines[1]?.startedAt).toBeUndefined();
    expect(o.status).toBe("preparing");
  });

  test("set once: a second tap, an undo of the status and a take-back of ready never move it", () => {
    let o = markStarted(order(), "tea", [0], t0 + 30_000);
    expect(markStarted(o, "tea", [0], t0 + 90_000)).toBe(o);
    o = markReady(o, "tea", [0], t0 + 120_000);
    o = unmarkReady(o, "tea", [0], t0 + 130_000);
    expect(o.lines[0]?.startedAt).toBe(t0 + 30_000);
    o = undoStatus(o, t0 + 140_000);
    expect(o.status).toBe("pending");
    expect(o.lines[0]?.startedAt).toBe(t0 + 30_000);
    o = advanceStatus(o, t0 + 200_000);
    expect(o.lines[0]?.startedAt).toBe(t0 + 30_000);
  });

  test("the counter's Start preparing starts every line not yet started; completing starts none", () => {
    const tapped = markStarted(order(), "tea", [0], t0 + 10_000);
    const back = undoStatus(tapped, t0 + 11_000);
    const preparing = advanceStatus(back, t0 + 20_000);
    expect(preparing.lines.map((l) => l.startedAt)).toEqual([t0 + 10_000, t0 + 20_000]);
    const fresh = advanceStatus(order(), t0 + 5_000);
    expect(fresh.lines.map((l) => l.startedAt)).toEqual([t0 + 5_000, t0 + 5_000]);
    const done = advanceStatus(fresh, t0 + 60_000);
    expect(done.lines.map((l) => l.startedAt)).toEqual([t0 + 5_000, t0 + 5_000]);
  });

  test("a line already ready or served is not started, nor any line of a completed order", () => {
    const ready = markReady(order(), "tea", [0], t0 + 60_000);
    expect(markStarted(ready, "tea", [0], t0 + 70_000).lines[0]?.startedAt).toBeUndefined();
    const served = markServed(order(), 1, t0 + 60_000);
    expect(markStarted(served, "kitchen", [1], t0 + 70_000).lines[1]?.startedAt).toBeUndefined();
    const preparing = advanceStatus(order(), t0 + 1_000);
    const completed = advanceStatus(
      { ...preparing, lines: preparing.lines.map(({ startedAt: _s, ...l }) => l) },
      t0 + 2_000,
    );
    expect(markStarted(completed, "tea", [0], t0 + 3_000)).toBe(completed);
  });

  test("a line of another station or out of range is refused, as for ready", () => {
    expect(codeOf(() => markStarted(order(), "tea", [1], t0))).toBe("wrong_station");
    expect(codeOf(() => markStarted(order(), "tea", [7], t0))).toBe("no_such_line");
  });

  test("the guest never sees it; the station does", () => {
    const o = markStarted(order(), "tea", [0], t0 + 30_000);
    expect(JSON.stringify(customerView(o))).not.toContain("startedAt");
    expect(stationView(o, "tea").lines[0]?.startedAt).toBe(t0 + 30_000);
  });
});
