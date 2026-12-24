/**
 * M19 checkpoint over HTTP (D-113 to D-117): the catalog changed, versioned and restored at run time; a proposal on a
 * never-lever refused; approve applies through the person's path, revert restores, expiry expires; a worse result after
 * 7 days raises a proposed revert, never an automatic one; the analyst's proposals, against a fake model, are kept only
 * when every number in their reason is backed.
 */

import { afterEach, beforeAll, describe, expect, test } from "vitest";
import type { ChatModel } from "../src/ai/model.ts";
import { DEFAULT_THEME } from "../src/core/theme.ts";
import { type App, createApp } from "../src/server/app.ts";
import { hashPin } from "../src/server/auth.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { TEST_PIN_COST } from "./support/auth.ts";
import { loadSample } from "./support/samples.ts";

const config = loadSample("tea-house");
const OWNER = "908172";
const MANAGER = "445577";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const t0 = Date.UTC(2026, 11, 1, 6, 0);
let ownerHash = "";
let managerHash = "";
let store: Store;
let app: App;
let now = t0;
let reply = "";

beforeAll(async () => {
  ownerHash = await hashPin(OWNER, TEST_PIN_COST);
  managerHash = await hashPin(MANAGER, TEST_PIN_COST);
});
afterEach(() => (store as Store | undefined)?.close());

function boot(): void {
  now = t0;
  store = openStore(":memory:");
  store.putStaff({ id: "meera", name: "Meera", pinHash: managerHash, role: "manager" });
  const model: ChatModel = { complete: async () => reply };
  app = createApp({
    config,
    store,
    ownerPinHash: ownerHash,
    look: { theme: DEFAULT_THEME, strings: {}, media: new Map(), imageOrigins: [] },
    now: () => now,
    ai: model,
  });
}

async function call(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await app.http.request(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
  const json = (await res.json().catch(() => ({}))) as any;
  return { status: res.status, body: json, cookie: res.headers.get("set-cookie")?.split(";")[0] };
}
const login = async (user: string, pin: string) => (await call("POST", "/api/login", { user, pin })).cookie as string;
type Item = { id: string; available?: boolean };
const sodaOn = async () => {
  const categories = (await call("GET", "/api/catalog")).body.categories as { items: Item[] }[];
  return categories.flatMap((c) => c.items).find((i) => i.id === "masala-soda")?.available !== false;
};

describe("the catalog at run time", () => {
  test("the owner changes it, it is versioned with who and why, the storefront follows, and an older version is restored", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const got = await call("GET", "/api/config/catalog", undefined, owner);
    expect(got.body.version).toBe(1);
    const body = structuredClone(got.body.body);
    const soda = body.categories
      .flatMap((c: { items: unknown[] }) => c.items)
      .find((i: { id: string }) => i.id === "masala-soda");
    soda.name = "Masala Soda (large)";
    const put = await call("PUT", "/api/config/catalog", { body, why: "bigger glass" }, owner);
    expect(put.status).toBe(200);
    expect(put.body.version).toEqual(
      expect.objectContaining({ version: 2, by: "owner", why: "bigger glass", source: "person" }),
    );
    expect(JSON.stringify((await call("GET", "/api/catalog")).body)).toContain("Masala Soda (large)");
    const list = await call("GET", "/api/config/catalog/versions", undefined, owner);
    expect(list.body.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const back = await call("POST", "/api/config/catalog/restore", { version: 1 }, owner);
    expect(back.body.version.version).toBe(3);
    expect(JSON.stringify((await call("GET", "/api/catalog")).body)).not.toContain("Masala Soda (large)");
  });

  test("an invalid catalog is refused with expected, found and where; a manager may not change it", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const body = structuredClone((await call("GET", "/api/config/catalog", undefined, owner)).body.body);
    body.categories[1].items[0].price = "free";
    const bad = await call("PUT", "/api/config/catalog", { body }, owner);
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({
      error: "bad_config",
      message: expect.stringMatching(/^catalog: categories\[1\]\.items\[0\]\.price: expected a price .* found "free"$/),
    });
    const manager = await login("meera", MANAGER);
    expect((await call("PUT", "/api/config/catalog", { body }, manager)).status).toBe(403);
  });
});

describe("proposals", () => {
  test("a proposal on a never-lever is refused, and nothing is stored", async () => {
    boot();
    const manager = await login("meera", MANAGER);
    for (const change of [
      { lever: "price", target: "masala-soda", to: 3000 },
      { lever: "flag", target: "ops.upi", to: false },
      { lever: "runner", target: "garden", to: "meera" },
      { lever: "flag", target: "retentionDays", to: 1 },
    ]) {
      const r = await call("POST", "/api/proposals", { change, why: "try it" }, manager);
      expect(r.status, change.lever).toBe(400);
      expect(r.body.error).toBe("never_lever");
    }
    expect((await call("GET", "/api/proposals", undefined, manager)).body.proposals).toEqual([]);
  });

  test("approve applies through the person's path and is audited; revert puts it back", async () => {
    boot();
    const manager = await login("meera", MANAGER);
    const owner = await login("owner", OWNER);
    const made = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "availability", target: "masala-soda", to: false }, why: "the soda machine is down" },
      manager,
    );
    expect(made.status).toBe(201);
    expect(made.body.proposal).toEqual(
      expect.objectContaining({
        status: "proposed",
        by: "meera",
        from: true,
        rollback: { lever: "availability", target: "masala-soda", to: true },
        expiresAt: t0 + 72 * HOUR,
      }),
    );
    const id = made.body.proposal.id;
    // A manager proposes; only the owner decides.
    expect((await call("POST", `/api/proposals/${id}/approve`, undefined, manager)).status).toBe(403);
    expect(await sodaOn()).toBe(true);
    const ok = await call("POST", `/api/proposals/${id}/approve`, undefined, owner);
    expect(ok.status).toBe(200);
    expect(ok.body.proposal).toEqual(expect.objectContaining({ status: "approved", decidedBy: "owner", before: 0 }));
    expect(await sodaOn()).toBe(false);
    const trail = (await call("GET", "/api/audit", undefined, owner)).body.audit;
    expect(trail[0]).toEqual(
      expect.objectContaining({ kind: "proposal", key: `p${id}`, from: "proposed", to: "approved" }),
    );
    expect(trail[1]).toEqual(
      expect.objectContaining({
        kind: "availability",
        key: "masala-soda",
        from: true,
        to: false,
        by: "owner",
        proposal: id,
      }),
    );
    // Approving twice is a state error.
    expect((await call("POST", `/api/proposals/${id}/approve`, undefined, owner)).status).toBe(409);
    const undone = await call("POST", `/api/proposals/${id}/revert`, undefined, owner);
    expect(undone.body.proposal.status).toBe("reverted");
    expect(await sodaOn()).toBe(true);
  });

  test("a sections proposal that adds a section and spots is stored as the editor's form, so it reverts", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const made = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "sections", target: "layout", to: [{ name: "Patio", spots: ["P1", "P2"] }] }, why: "summer" },
      owner,
    );
    expect(made.status).toBe(201);
    const id = made.body.proposal.id;
    expect((await call("POST", `/api/proposals/${id}/approve`, undefined, owner)).status).toBe(200);
    const layout = (await call("GET", "/api/sections", undefined, owner)).body.sections;
    expect(made.body.proposal.change.to).toEqual(layout);
    const undone = await call("POST", `/api/proposals/${id}/revert`, undefined, owner);
    expect(undone.status).toBe(200);
    expect(undone.body.proposal.status).toBe("reverted");
    expect((await call("GET", "/api/sections", undefined, owner)).body.sections).toEqual(made.body.proposal.from);
  });

  test("a proposal whose lever moved since is stale; a revert after someone changed it is refused", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const propose = async () =>
      (
        await call(
          "POST",
          "/api/proposals",
          { change: { lever: "count", target: "masala-soda", to: 20 }, why: "batch of 20" },
          owner,
        )
      ).body.proposal.id;
    const a = await propose();
    await call("PUT", "/api/menu/items/masala-soda", { count: 5 }, owner);
    const stale = await call("POST", `/api/proposals/${a}/approve`, undefined, owner);
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/expected count masala-soda to be null as when it was proposed, found 5/);
    const b = await propose();
    expect((await call("POST", `/api/proposals/${b}/approve`, undefined, owner)).status).toBe(200);
    await call("PUT", "/api/menu/items/masala-soda", { count: 7 }, owner);
    const moved = await call("POST", `/api/proposals/${b}/revert`, undefined, owner);
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe("moved");
  });

  test("an unanswered proposal expires, and an expired one can't be approved", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const id = (
      await call(
        "POST",
        "/api/proposals",
        { change: { lever: "flag", target: "ops.messages", to: false }, why: "quiet day", expiresInHours: 2 },
        owner,
      )
    ).body.proposal.id;
    now += 2 * HOUR;
    expect((await call("GET", "/api/proposals", undefined, owner)).body.proposals[0].status).toBe("expired");
    const late = await call("POST", `/api/proposals/${id}/approve`, undefined, owner);
    expect(late.status).toBe(409);
    expect(late.body.message).toMatch(/expected a proposed proposal, found it expired/);
  });

  test("routing moves a category to another station as a new stations version, and reverts", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const id = (
      await call(
        "POST",
        "/api/proposals",
        { change: { lever: "routing", target: "soda", to: "tea" }, why: "the tea bench has the soda maker" },
        owner,
      )
    ).body.proposal.id;
    await call("POST", `/api/proposals/${id}/approve`, undefined, owner);
    const stations = (await call("GET", "/api/config/stations", undefined, owner)).body;
    expect(stations.version).toBe(2);
    expect(stations.body.find((s: { id: string }) => s.id === "tea").categories).toContain("soda");
    await call("POST", `/api/proposals/${id}/revert`, undefined, owner);
    const back = (await call("GET", "/api/config/stations", undefined, owner)).body;
    expect(back.version).toBe(3);
    expect(back.body.find((s: { id: string }) => s.id === "kitchen").categories).toContain("soda");
  });

  test("measured: after 7 days a worse result raises a proposed revert for the owner, and nothing reverts by itself", async () => {
    boot();
    const owner = await login("owner", OWNER);
    // A week of orders before the change, none after it.
    for (let d = 7; d >= 1; d--) {
      now = t0 - d * DAY;
      const r = await call("POST", "/api/orders", {
        clientKey: `measure-key-${d}-abcdefgh`,
        lines: [{ itemId: "masala-soda", qty: 1 }],
      });
      expect(r.status).toBe(201);
    }
    now = t0;
    const id = (
      await call(
        "POST",
        "/api/proposals",
        { change: { lever: "flag", target: "features.featured", to: true }, why: "show the favourites first" },
        owner,
      )
    ).body.proposal.id;
    const approved = (await call("POST", `/api/proposals/${id}/approve`, undefined, owner)).body.proposal;
    expect(approved.before).toBe(7);
    now = t0 + 7 * DAY;
    // A sign-in lasts 12 hours, so the owner signs in again a week on.
    let later = await login("owner", OWNER);
    expect((await call("GET", "/api/proposals", undefined, later)).body.proposals[0].after).toBeUndefined();
    now = t0 + 8 * DAY;
    later = await login("owner", OWNER);
    const list = (await call("GET", "/api/proposals", undefined, later)).body.proposals;
    const measured = list.find((p: { id: number }) => p.id === id);
    expect(measured).toEqual(expect.objectContaining({ status: "approved", before: 7, after: 0, verdict: "worse" }));
    const revert = list.find((p: { revertOf?: number }) => p.revertOf === id);
    expect(revert).toEqual(
      expect.objectContaining({
        status: "proposed",
        by: "measure",
        change: { lever: "flag", target: "features.featured", to: false },
      }),
    );
    // Still on until the owner approves the revert, which marks the original reverted.
    const featured = async () =>
      (await call("GET", "/api/flags", undefined, later)).body.flags.find(
        (f: { key: string }) => f.key === "features.featured",
      ).value;
    expect(await featured()).toBe(true);
    await call("POST", `/api/proposals/${revert.id}/approve`, undefined, later);
    const after = (await call("GET", "/api/proposals", undefined, later)).body.proposals;
    expect(after.find((p: { id: number }) => p.id === id).status).toBe("reverted");
    expect(await featured()).toBe(false);
  });
});

describe("the analyst proposes, against a fake model", () => {
  test("a backed proposal is stored; one with an unbacked number is refused and the refusal audited", async () => {
    boot();
    const owner = await login("owner", OWNER);
    await call("POST", "/api/orders", {
      clientKey: "analyst-key-1-abcdefgh",
      lines: [{ itemId: "masala-soda", qty: 2 }],
    });
    reply = [
      "Today had 1 order [today.orders].",
      'PROPOSE {"lever":"count","target":"Masala Soda","to":30,"why":"Masala Soda was ordered 2 times today [today.mostOrdered.1]."}',
      'PROPOSE {"lever":"availability","target":"Masala Soda","to":false,"why":"Only 14 orders came today [today.orders]."}',
    ].join("\n");
    const r = await call("POST", "/api/owner/ask", { question: "What should I change?", propose: true }, owner);
    expect(r.status).toBe(200);
    expect(r.body.answer.text).toBe("Today had 1 order [today.orders].");
    expect(r.body.proposals).toEqual([
      expect.objectContaining({
        by: "analyst",
        change: { lever: "count", target: "masala-soda", to: 30 },
        evidence: [expect.objectContaining({ key: "today.mostOrdered.1", value: "2" })],
      }),
    ]);
    expect(r.body.refused).toEqual([expect.stringMatching(/found unbacked 14/)]);
    const trail = (await call("GET", "/api/audit", undefined, owner)).body.audit;
    expect(trail[0]).toEqual(expect.objectContaining({ kind: "proposal", key: "refused", by: "analyst" }));
    // A never-lever from the model is refused by the same table.
    reply = 'PROPOSE {"lever":"price","target":"Masala Soda","to":20,"why":"Today had 1 order [today.orders]."}';
    const never = await call("POST", "/api/owner/ask", { question: "Raise prices?", propose: true }, owner);
    expect(never.body.proposals).toEqual([]);
    expect(never.body.refused).toEqual([expect.stringMatching(/^never_lever: lever "price" is never proposed/)]);
  });
});
