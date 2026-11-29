/** `POST /api/orders/mine` (D-107): one read of a guest's own orders, matching keys only, up to the cap. */

import { afterEach, describe, expect, test } from "vitest";
import { advanceStatus, type Order } from "../src/core/orders.ts";
import { createApp, MAX_MINE } from "../src/server/app.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { loadSample } from "./support/samples.ts";

const cafe = loadSample("garden-cafe");
const t0 = Date.UTC(2026, 11, 1, 11, 0);
let store: Store;
let http: ReturnType<typeof createApp>["http"];
afterEach(() => (store as Store | undefined)?.close());

function boot(limits?: { mine?: { max: number; windowMs: number } }): void {
  store = openStore(":memory:");
  http = createApp({
    config: cafe,
    store,
    ownerPinHash: "x",
    now: () => t0,
    ...(limits ? { limits } : {}),
  }).http;
}

let n = 0;
async function place(): Promise<{ id: string; key: string; token: string }> {
  const res = await http.request("/api/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientKey: `mine-key-${++n}-abcdefghij`, lines: [{ itemId: "carrot-cake", qty: 1 }] }),
  });
  expect(res.status).toBe(201);
  const j = (await res.json()) as { order: { id: string; token: string }; key: string };
  return { id: j.order.id, key: j.key, token: j.order.token };
}
const mine = (orders: unknown) =>
  http.request("/api/orders/mine", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ orders }),
  });

describe("POST /api/orders/mine", () => {
  test("returns the customer view of each order whose key matches, in the order asked", async () => {
    boot();
    const a = await place();
    const b = await place();
    const res = await mine([b, a]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { orders: { id: string; token: string; key?: string }[] };
    expect(body.orders.map((o) => o.token)).toEqual([b.token, a.token]);
    expect(JSON.stringify(body)).not.toContain(a.key);
  });

  test("a wrong key or an unknown id is left out, never an error for the rest", async () => {
    boot();
    const a = await place();
    const b = await place();
    const res = await mine([{ id: a.id, key: b.key }, { id: "nope", key: "x" }, b]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { orders: { id: string }[] };
    expect(body.orders.map((o) => o.id)).toEqual([b.id]);
  });

  test("more than the cap is refused with what was expected", async () => {
    boot();
    const refs = Array.from({ length: MAX_MINE + 1 }, (_, i) => ({ id: `o${i}`, key: "k" }));
    const res = await mine(refs);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toContain(String(MAX_MINE));
  });

  test("a malformed body is a 400", async () => {
    boot();
    expect((await mine("nope")).status).toBe(400);
  });

  test("one malformed ref is skipped, not a failure for the rest", async () => {
    boot();
    const a = await place();
    const res = await mine([{ id: "x".repeat(70), key: "k" }, { id: 1, key: "k" }, "nope", a]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { orders: { id: string }[] };
    expect(body.orders.map((o) => o.id)).toEqual([a.id]);
  });

  test("a completed order is still returned", async () => {
    boot();
    const a = await place();
    const o = store.getOrder(a.id)?.order as Order;
    store.saveOrder(advanceStatus(advanceStatus(o, t0 + 1000), t0 + 2000), "order.status", t0 + 2000);
    expect(store.getOrder(a.id)?.order.status).toBe("completed");
    const body = (await (await mine([a])).json()) as { orders: { status: string }[] };
    expect(body.orders.map((x) => x.status)).toEqual(["completed"]);
  });

  test("is rate-limited per address", async () => {
    boot({ mine: { max: 2, windowMs: 60_000 } });
    expect((await mine([])).status).toBe(200);
    expect((await mine([])).status).toBe(200);
    expect((await mine([])).status).toBe(429);
  });
});
