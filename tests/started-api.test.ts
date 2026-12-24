/** M18 over HTTP: a station's Start tap and the counter's Start preparing set a line's start once; the guest never sees it. */

import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { loadConfig } from "../src/core/config.ts";
import { createApp } from "../src/server/app.ts";
import { hashPin } from "../src/server/auth.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { TEST_PIN_COST } from "./support/auth.ts";
import { sampleRaw } from "./support/samples.ts";

const config = loadConfig(sampleRaw("garden-cafe"));
const t0 = Date.UTC(2026, 11, 1, 11, 0); // 11:00 in Lisbon, open
const PIN = "908172";
let hash = "";
let now = t0;
let store: Store;
let http: ReturnType<typeof createApp>["http"];
let owner = "";

beforeAll(async () => {
  hash = await hashPin(PIN, TEST_PIN_COST);
});
afterEach(() => store.close());

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  const res = await http.request(path, {
    method,
    headers: h,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
  return { status: res.status, body: (await res.json()) as any, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}

async function boot(): Promise<void> {
  now = t0;
  store = openStore(":memory:");
  http = createApp({ config, store, ownerPinHash: hash, now: () => now }).http;
  owner = (await call("POST", "/api/login", { user: "owner", pin: PIN })).cookie as string;
}

const staff = () => ({ cookie: owner });
async function place() {
  const r = await call("POST", "/api/orders", {
    clientKey: `started-api-key-${now}-abcdef`,
    lines: [
      { itemId: "espresso", qty: 1 },
      { itemId: "espresso", qty: 2 },
    ],
  });
  expect(r.status).toBe(201);
  return { id: r.body.order.id as string, key: r.body.key as string };
}

describe("line started over HTTP (D-108)", () => {
  test("a station's start sets it once and moves the order to preparing; a repeat keeps the first time", async () => {
    await boot();
    const o = await place();
    now += 30_000;
    const r = await call("POST", "/api/stations/bar/start", { lines: [{ orderId: o.id, index: 0 }] }, staff());
    expect(r.status).toBe(200);
    expect(r.body.orders[0].lines[0].startedAt).toBe(now);
    expect(r.body.orders[0].lines[1].startedAt).toBeUndefined();
    expect(r.body.orders[0].status).toBe("preparing");
    const first = now;
    now += 30_000;
    const again = await call("POST", "/api/stations/bar/start", { lines: [{ orderId: o.id, index: 0 }] }, staff());
    expect(again.body.orders[0].lines[0].startedAt).toBe(first);
    expect(store.oplogDay("2026-12-01").filter((f) => f.kind === "line.started")).toHaveLength(1);
  });

  test("a start needs a staff session, and a line of another station is refused", async () => {
    await boot();
    const o = await place();
    expect((await call("POST", "/api/stations/bar/start", { lines: [{ orderId: o.id, index: 0 }] })).status).toBe(401);
    const wrong = await call("POST", "/api/stations/kitchen/start", { lines: [{ orderId: o.id, index: 0 }] }, staff());
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toBe("wrong_station");
  });

  test("the counter's Start preparing starts every line; the guest's view carries no start", async () => {
    await boot();
    const o = await place();
    now += 45_000;
    const r = await call("POST", `/api/orders/${o.id}/advance?from=pending`, undefined, staff());
    expect(r.body.order.lines.map((l: { startedAt?: number }) => l.startedAt)).toEqual([now, now]);
    const guest = await call("GET", `/api/orders/${o.id}`, undefined, { "x-order-key": o.key });
    expect(guest.status).toBe(200);
    expect(JSON.stringify(guest.body)).not.toContain("startedAt");
  });
});
