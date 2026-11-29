import { describe, expect, test } from "vitest";
import { readyCount, runningTotal } from "../src/client/my-orders.ts";

const o = (totalMinor: number, outstandingMinor: number, ready = false, served = false) => ({
  totalMinor,
  outstandingMinor,
  ready,
  served,
});

describe("my orders figures", () => {
  test("the running total counts as paid only what a person confirmed", () => {
    expect(runningTotal([o(3000, 0), o(4500, 4500), o(1000, 400)])).toEqual({ total: 8500, paid: 3600, left: 4900 });
    expect(runningTotal([])).toEqual({ total: 0, paid: 0, left: 0 });
  });

  test("ready counts orders to collect, not those already handed over", () => {
    expect(readyCount([o(1, 0, true), o(1, 0, true, true), o(1, 0, false)])).toBe(1);
  });
});
