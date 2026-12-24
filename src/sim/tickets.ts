/**
 * A day of the operational log as tickets (D-110): one ticket per order and station, the unit a station works on. A
 * ticket's start is its first line's start, its ready time its last line's, and it is ready only when every line is.
 */

import type { OpFact } from "../core/oplog.ts";

export interface TicketItem {
  item: string;
  qty: number;
}

export interface Ticket {
  orderId: string;
  station: string;
  placedAt: number;
  items: TicketItem[];
  startedAt?: number;
  readyAt?: number;
  servedAt?: number;
}

interface LineState {
  item: string;
  qty: number;
  station: string;
  startedAt?: number;
  readyAt?: number;
  servedAt?: number;
}

/** The tickets of a day's facts, in the order they were placed. Orders placed on another day are left out. */
export function ticketsFromFacts(facts: readonly OpFact[]): Ticket[] {
  const orders = new Map<string, { placedAt: number; lines: Map<number, LineState> }>();
  const sorted = [...facts].sort((a, b) => a.at - b.at);
  for (const f of sorted) {
    if (f.orderId === undefined) continue;
    if (f.kind === "order.placed") {
      const lines = new Map<number, LineState>();
      const data = f.data as { lines: { item: string; qty: number; station: string }[] } | undefined;
      data?.lines.forEach((l, i) => {
        lines.set(i, { item: l.item, qty: l.qty, station: l.station });
      });
      orders.set(f.orderId, { placedAt: f.at, lines });
      continue;
    }
    const o = orders.get(f.orderId);
    if (o === undefined || f.line === undefined) continue;
    if (f.kind === "line.added" && f.item !== undefined && f.station !== undefined) {
      o.lines.set(f.line, { item: f.item, qty: f.qty ?? 1, station: f.station });
      continue;
    }
    const l = o.lines.get(f.line);
    if (l === undefined) continue;
    if (f.kind === "line.started") l.startedAt ??= f.at;
    else if (f.kind === "line.ready") l.readyAt = f.at;
    else if (f.kind === "line.unready") delete l.readyAt;
    else if (f.kind === "line.served") l.servedAt = f.at;
  }
  const out: Ticket[] = [];
  for (const [orderId, o] of orders) {
    const byStation = new Map<string, LineState[]>();
    for (const l of o.lines.values()) byStation.set(l.station, [...(byStation.get(l.station) ?? []), l]);
    for (const [station, lines] of byStation) {
      const t: Ticket = {
        orderId,
        station,
        placedAt: o.placedAt,
        items: lines.map((l) => ({ item: l.item, qty: l.qty })),
      };
      const starts = lines.flatMap((l) => (l.startedAt === undefined ? [] : [l.startedAt]));
      if (starts.length > 0) t.startedAt = Math.min(...starts);
      if (lines.every((l) => l.readyAt !== undefined)) t.readyAt = Math.max(...lines.map((l) => l.readyAt as number));
      if (lines.every((l) => l.servedAt !== undefined))
        t.servedAt = Math.max(...lines.map((l) => l.servedAt as number));
      out.push(t);
    }
  }
  return out.sort((a, b) => a.placedAt - b.placedAt || a.orderId.localeCompare(b.orderId));
}
