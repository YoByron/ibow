/**
 * The operational log (D-109): one append-only fact per thing that happened in the business, kept for `oplogDays`, so the
 * twin can read its own history long after the orders' names and notes are gone. A fact carries ids, items, stations,
 * quantities, money and times, and nothing personal: no customer name, no note, no message, no review, and not who on
 * the staff did it (the audits that need a person keep their own rows). Facts are derived here, in code, from an order
 * before and after a change, so every path that saves an order logs the same way.
 */

import type { FlagValue } from "./flags.ts";
import type { Order, OrderLine } from "./orders.ts";
import type { PaymentMethod } from "./payments.ts";

export type OpKind =
  | "order.placed"
  | "line.added"
  | "line.started"
  | "line.ready"
  | "line.unready"
  | "line.served"
  | "payment.confirmed"
  | "payment.topup"
  | "refund"
  | "room.settled"
  | "flag";

/** One fact. Fields a kind does not use are absent. */
export interface OpFact {
  at: number;
  kind: OpKind;
  orderId?: string;
  /** The line's index in its order. */
  line?: number;
  station?: string;
  item?: string;
  qty?: number;
  amountMinor?: number;
  method?: PaymentMethod;
  /** `order.placed`: its lines; `room.settled`: the room and how many orders; `flag`: the key, from and to. */
  data?: OpData;
}

export type OpData =
  | { lines: { item: string; qty: number; station: string }[] }
  | { room: string; orders: number }
  | { key: string; from: FlagValue | null; to: FlagValue };

/** A fact read back from the store, with its id and the business day it was logged under. */
export interface StoredFact extends OpFact {
  id: number;
  day: string;
}

const lineFact = (kind: OpKind, at: number, orderId: string, i: number, l: OrderLine): OpFact => ({
  at,
  kind,
  orderId,
  line: i,
  station: l.stationId,
  item: l.itemId,
  qty: l.qty,
});

/**
 * The facts of one change to an order, in the order they happened within it: placed (or lines added), started, ready
 * or taken back, served, then money. `before` is the stored order, undefined for a new one. Each fact's time is the
 * time on the record it comes from (a line's `readyAt`, a payment's `at`), falling back to `now`.
 */
export function orderFacts(before: Order | undefined, after: Order, now: number): OpFact[] {
  const out: OpFact[] = [];
  const id = after.id;
  if (before === undefined) {
    out.push({
      at: after.createdAt,
      kind: "order.placed",
      orderId: id,
      data: { lines: after.lines.map((l) => ({ item: l.itemId, qty: l.qty, station: l.stationId })) },
    });
  }
  after.lines.forEach((l, i) => {
    const was = before?.lines[i];
    // A guest's edit replaces lines before any is started; a line whose item changed is a new line.
    const same = was !== undefined && was.itemId === l.itemId && was.stationId === l.stationId;
    if (before !== undefined && !same) out.push(lineFact("line.added", now, id, i, l));
    const prior = same ? was : undefined;
    if (l.startedAt !== undefined && prior?.startedAt === undefined) {
      out.push(lineFact("line.started", l.startedAt, id, i, l));
    }
    if (l.ready && !(prior?.ready ?? false)) out.push(lineFact("line.ready", l.readyAt ?? now, id, i, l));
    if (!l.ready && (prior?.ready ?? false) && !l.served) out.push(lineFact("line.unready", now, id, i, l));
    if (l.served && !(prior?.served ?? false)) out.push(lineFact("line.served", l.servedAt ?? now, id, i, l));
  });
  const p = after.payment;
  if (p.state === "confirmed") {
    // Only a person's confirmation is money received; a guest's claim is never logged as money (Ordered ≠ Received).
    if (before?.payment.state !== "confirmed") {
      out.push({ at: p.at, kind: "payment.confirmed", orderId: id, amountMinor: p.amountMinor, method: p.method });
    }
    const had = before?.payment.state === "confirmed" ? before.payment : undefined;
    for (const t of (p.topUps ?? []).slice(had?.topUps?.length ?? 0)) {
      out.push({ at: t.at, kind: "payment.topup", orderId: id, amountMinor: t.amountMinor, method: t.method });
    }
    for (const r of (p.refunds ?? []).slice(had?.refunds?.length ?? 0)) {
      out.push({ at: r.at, kind: "refund", orderId: id, amountMinor: r.amountMinor, method: r.method });
    }
  }
  return out;
}
