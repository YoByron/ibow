/** M18: the operational log appends one fact per operational change, keeps nothing personal and is pruned at oplogDays. */

import { afterEach, describe, expect, test } from "vitest";
import { DEFAULT_OPLOG_DAYS, parseBusiness } from "../src/core/config.ts";
import { guestMessage } from "../src/core/messages.ts";
import { orderFacts } from "../src/core/oplog.ts";
import {
  addLines,
  advanceStatus,
  createOrder,
  markReady,
  markServed,
  markStarted,
  type Order,
} from "../src/core/orders.ts";
import { claimPayment, confirmPayment, refundPayment } from "../src/core/payments.ts";
import { settleRoom } from "../src/core/rooms.ts";
import { startRetention } from "../src/server/retention.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import type { Rush } from "./support/rush.ts";
import { loadSample, readSample } from "./support/samples.ts";

const config = loadSample("tea-house");
const zone = config.business.timeZone;
const DAY = 86_400_000;
// 10:00 in the business's zone on 2026-12-01 is well inside one business day.
const t0 = Date.UTC(2026, 11, 1, 4, 30);
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

function fresh(): Store {
  const s = openStore(":memory:");
  s.useTimeZone(zone);
  stores.push(s);
  return s;
}

// Two single-priced items, from two stations where the sample has them.
const priced = [...config.items.values()].filter((e) => e.item.price !== undefined);
const first = priced[0] as (typeof priced)[number];
const other = priced.find(
  (e) => config.stationByCategory.get(e.categoryId) !== config.stationByCategory.get(first.categoryId),
);
const items = [first.item.id, (other ?? (priced[1] as typeof first)).item.id];
let n = 0;
function place(store: Store, at: number, extra: { customerName?: string; note?: string } = {}): Order {
  n++;
  const id = `o-${n}`;
  return store.createOrder({
    id,
    secret: `s-${n}`,
    clientKey: `client-key-${n}-xxxxxxxx`,
    now: at,
    timeZone: zone,
    build: (token) =>
      createOrder(config, {
        id,
        token,
        now: at,
        lines: [
          { itemId: items[0] as string, qty: 2, ...(extra.note ? { note: extra.note } : {}) },
          { itemId: items[items.length - 1] as string, qty: 1 },
        ],
        ...(extra.customerName ? { customerName: extra.customerName } : {}),
      }),
  }).order;
}

describe("operational log", () => {
  test("business.json may set oplogDays, 1 to 3650, default 400", () => {
    const b = { name: "B", currency: "INR", timeZone: "Asia/Kolkata" };
    expect(DEFAULT_OPLOG_DAYS).toBe(400);
    expect(parseBusiness(b).oplogDays).toBe(400);
    expect(parseBusiness({ ...b, oplogDays: 90 }).oplogDays).toBe(90);
    expect(() => parseBusiness({ ...b, oplogDays: 0 })).toThrow(/oplogDays/);
  });

  test("a day's facts in order: placed, started, ready, served, confirmed; a claim is not money", () => {
    const store = fresh();
    let o = place(store, t0);
    const s0 = o.lines[0]?.stationId as string;
    o = { ...o, payment: claimPayment(o.payment, { method: "upi", amountMinor: 100, now: t0 + 5_000 }) };
    store.saveOrder(o, "order.updated", t0 + 5_000);
    o = markStarted(o, s0, [0], t0 + 30_000);
    store.saveOrder(o, "order.updated", t0 + 30_000);
    o = markReady(o, s0, [0], t0 + 150_000);
    store.saveOrder(o, "order.updated", t0 + 150_000);
    o = markServed(o, 0, t0 + 200_000, "counter");
    o = {
      ...o,
      payment: confirmPayment(
        { state: "unpaid" },
        { by: "counter", method: "cash", amountMinor: 900, now: t0 + 210_000 },
      ),
    };
    store.saveOrder(o, "order.updated", t0 + 210_000);
    const facts = store.oplogDay("2026-12-01");
    expect(facts.map((f) => f.kind)).toEqual([
      "order.placed",
      "line.started",
      "line.ready",
      "line.served",
      "payment.confirmed",
    ]);
    expect(facts[0]).toMatchObject({ at: t0, orderId: o.id, day: "2026-12-01" });
    expect(facts[1]).toMatchObject({ at: t0 + 30_000, line: 0, station: s0, item: items[0], qty: 2 });
    expect(facts[4]).toMatchObject({ amountMinor: 900, method: "cash" });
  });

  test("a refund, a top-up, lines added, a take-back and a flag change are facts too; a room settlement is a marker", () => {
    const before = place(fresh(), t0);
    const paid = {
      ...before,
      payment: confirmPayment(before.payment, { by: "c", method: "cash", amountMinor: 10, now: t0 + 1 }),
    };
    const refunded = {
      ...paid,
      payment: refundPayment(paid.payment, { by: "c", method: "cash", amountMinor: 5, now: t0 + 2 }),
    };
    expect(orderFacts(paid, refunded, t0 + 2).map((f) => f.kind)).toEqual(["refund"]);
    const added = addLines(config, paid, [{ itemId: items[0] as string, qty: 1 }]);
    expect(orderFacts(paid, added, t0 + 3)).toEqual([
      {
        at: t0 + 3,
        kind: "line.added",
        orderId: before.id,
        line: 2,
        station: added.lines[2]?.stationId,
        item: items[0],
        qty: 1,
      },
    ]);
    const s0 = before.lines[0]?.stationId as string;
    const ready = markReady(before, s0, [0], t0 + 4);
    const back = { ...ready, lines: ready.lines.map((l, i) => (i === 0 ? { ...l, ready: false } : l)) };
    expect(orderFacts(ready, back, t0 + 5).map((f) => f.kind)).toEqual(["line.unready"]);

    const store = fresh();
    store.setFlag({ key: "ops.messages", value: true, from: false, by: "owner", level: "owner", at: t0 });
    const room: Order = { ...place(store, t0 + 10), roomBill: { room: "r1" } };
    store.saveOrder(room, "order.updated", t0 + 10);
    const total = room.lines.reduce((sum, l) => sum + l.qty * l.unitMinor, 0);
    store.settleRoom(
      { room: "r1", label: "Room 1", at: t0 + 20, by: "c", level: "counter", method: "cash", amountMinor: total },
      (id) =>
        settleRoom([room], { room: "r1", settlement: id, by: "c", method: "cash", amountMinor: total, now: t0 + 20 }),
    );
    const facts = store.oplogDay("2026-12-01");
    expect(facts.map((f) => f.kind)).toEqual(["flag", "order.placed", "payment.confirmed", "room.settled"]);
    expect(facts[0]?.data).toEqual({ key: "ops.messages", from: false, to: true });
    expect(facts[3]).toMatchObject({ amountMinor: total, method: "cash", data: { room: "r1", orders: 1 } });
  });

  test("no personal field: names, notes, messages and staff ids never reach the log", () => {
    const store = fresh();
    let o = place(store, t0, { customerName: "Priyanka Q", note: "for Zebulon" });
    o = guestMessage(o, { text: "I am Wilhelmina at table 3" }, t0 + 1_000, undefined);
    store.saveMessages(o, t0 + 1_000);
    o = advanceStatus(o, t0 + 2_000);
    o = markServed(o, 0, t0 + 3_000, "runner-ophelia");
    o = {
      ...o,
      payment: confirmPayment(o.payment, {
        by: "cashier-bartholomew",
        method: "upi",
        amountMinor: 50,
        now: t0 + 4_000,
      }),
    };
    store.saveOrder(o, "order.updated", t0 + 4_000);
    store.setFlag({ key: "ai", value: true, from: false, by: "admin-cordelia", level: "admin", at: t0 + 5_000 });
    const all = JSON.stringify(store.exportData("2026-12-01", "2026-12-01").oplog);
    for (const secret of ["Priyanka", "Zebulon", "Wilhelmina", "ophelia", "bartholomew", "cordelia"]) {
      expect(all).not.toContain(secret);
    }
    expect(store.oplogDay("2026-12-01").length).toBeGreaterThanOrEqual(5);
  });

  test("pruned at oplogDays by the retention pass, a whole business day at a time", () => {
    const store = fresh();
    place(store, t0);
    place(store, t0 + 3 * DAY);
    const stop = startRetention({
      store,
      days: 30,
      oplogDays: 2,
      now: () => t0 + 4 * DAY,
      timeZone: zone,
      everyMs: DAY,
    });
    stop();
    expect(store.oplogDay("2026-12-01")).toEqual([]);
    expect(store.oplogDay("2026-12-04").map((f) => f.kind)).toEqual(["order.placed"]);
    // The orders themselves stay: the log has its own clock.
    expect(store.ordersOnDay("2026-12-01")).toHaveLength(1);
  });

  test("a 300-order day adds 2 facts per order and 3 per line, the rows D-109 states", () => {
    const store = fresh();
    const rush = readSample("tea-house", "rush.json") as Rush;
    let lines = 0;
    rush.orders.forEach((r, i) => {
      const id = `rush-${i}`;
      let o = store.createOrder({
        id,
        secret: `s-${i}`,
        clientKey: `rush-key-${i}-xxxxxxxxxx`,
        now: r.at,
        timeZone: zone,
        build: (token) => createOrder(config, { id, token, now: r.at, lines: r.lines }),
      }).order;
      lines += o.lines.length;
      o = advanceStatus(o, r.at + 30_000);
      store.saveOrder(o, "order.status", r.at + 30_000);
      for (const s of new Set(o.lines.map((l) => l.stationId))) {
        o = markReady(
          o,
          s,
          o.lines.flatMap((l, k) => (l.stationId === s ? [k] : [])),
          r.at + 150_000,
        );
        store.saveOrder(o, "order.updated", r.at + 150_000);
      }
      o = {
        ...o,
        payment: confirmPayment(o.payment, { by: "c", method: r.payment, amountMinor: 1, now: r.at + 160_000 }),
      };
      o.lines.forEach((_, k) => {
        o = markServed(o, k, r.at + 200_000, "c");
      });
      store.saveOrder(o, "order.updated", r.at + 200_000);
    });
    // 17:00 to 19:00 in the business's zone: one business day.
    const facts = store.oplogDay("2026-11-26");
    console.log(`300-order day: ${rush.orders.length} orders, ${lines} lines, ${facts.length} facts in the log`);
    expect(facts).toHaveLength(2 * rush.orders.length + 3 * lines);
  });
});
