/**
 * M20 over HTTP (D-122, D-123): every new proposal carries its rehearsal; the owner asks the twin to propose, and it stores
 * only the single best change that beats the set-up in force, as `twin`, with one `twin` audit row per run whose `to` is
 * `{text, figures}`; nothing applies without the owner; an approved, rehearsed proposal is measured from the log after
 * its 7 days; a demo's hourly pass runs the twin once per new day of log.
 */

import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { type Config, loadConfig } from "../src/core/config.ts";
import type { Proposal } from "../src/core/proposals.ts";
import { DEFAULT_THEME } from "../src/core/theme.ts";
import { instantOn } from "../src/demo/clock.ts";
import { type DemoRush, seedDemo, topUpDemo } from "../src/demo/seed.ts";
import { type App, createApp } from "../src/server/app.ts";
import { hashPin } from "../src/server/auth.ts";
import { NOT_REHEARSED_HERE } from "../src/server/proposals.ts";
import { forecastError } from "../src/sim/rehearse.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { TEST_PIN_COST } from "./support/auth.ts";
import { readSample, sampleRaw } from "./support/samples.ts";

const OWNER = "908172";
const MANAGER = "445577";
const DAY = 86_400_000;
const rush = readSample("tea-house", "rush.json") as DemoRush;
const raw = sampleRaw("tea-house");
const fine = loadConfig(raw);
/** The tea house with its momos made at the one-person tea counter: a bottleneck a routing change relieves. */
const misrouted: Config = loadConfig({
  ...raw,
  stations: (raw.stations as { id: string; categories: string[] }[]).map((s) =>
    s.id === "tea"
      ? { ...s, categories: [...s.categories, "momos"] }
      : { ...s, categories: s.categories.filter((c) => c !== "momos") },
  ),
});
let ownerHash = "";
let managerHash = "";
let store: Store;
let app: App;
let now = 0;

beforeAll(async () => {
  ownerHash = await hashPin(OWNER, TEST_PIN_COST);
  managerHash = await hashPin(MANAGER, TEST_PIN_COST);
});
afterEach(() => (store as Store | undefined)?.close());

/** A store with four seeded days of `config`'s business, and an app over it with the twin on or off. */
function boot(config: Config, twin: boolean): void {
  const zone = config.business.timeZone;
  now = instantOn(zone, Date.UTC(2026, 11, 5, 12), 8, 0);
  store = openStore(":memory:");
  store.useTimeZone(zone);
  seedDemo(store, { config, rush, now, upi: false, pastDays: 3 });
  store.putStaff({ id: "meera", name: "Meera", pinHash: managerHash, role: "manager" });
  app = createApp({
    config,
    store,
    ownerPinHash: ownerHash,
    look: { theme: DEFAULT_THEME, strings: {}, media: new Map(), imageOrigins: [] },
    now: () => now,
    twin,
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
const twinRows = async (owner: string) =>
  (
    (await call("GET", "/api/audit", undefined, owner)).body.audit as { kind: string; to: unknown; proposal?: number }[]
  ).filter((r) => r.kind === "twin");

describe("rehearsal at propose time", { timeout: 120_000 }, () => {
  test("a person's routing proposal carries a forecast over the last 3 days; a switch says why it isn't rehearsed", async () => {
    boot(fine, true);
    const manager = await login("meera", MANAGER);
    const p = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "routing", target: "mocktails", to: "tea" }, why: "drinks off the kitchen" },
      manager,
    );
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const r = p.body.proposal.rehearsal;
    expect(r.rehearsed).toBe(true);
    expect(r.forecast.basis.days).toHaveLength(3);
    expect(r.forecast.basis.calibrated).toBe(true);
    expect(r.forecast.after.p90Ms).toBeGreaterThan(0);
    const flag = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "flag", target: "ops.messages", to: false }, why: "quieter phones" },
      manager,
    );
    expect(flag.body.proposal.rehearsal).toEqual({ rehearsed: false, reason: expect.stringMatching(/switch/) });
  });

  test("without the twin (a Worker), a proposal says why it carries none, and propose-now is not here", async () => {
    boot(fine, false);
    const owner = await login("owner", OWNER);
    const p = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "routing", target: "mocktails", to: "tea" }, why: "drinks off the kitchen" },
      owner,
    );
    expect(p.body.proposal.rehearsal).toEqual({ rehearsed: false, reason: NOT_REHEARSED_HERE });
    const run = await call("POST", "/api/twin/propose", {}, owner);
    expect(run.status).toBe(501);
    expect(run.body.error).toBe("not_here");
  });
});

describe("the twin proposes", { timeout: 180_000 }, () => {
  test("only the owner asks; it proposes the best change, as twin, rehearsed; nothing applies; asking again repeats nothing", async () => {
    boot(misrouted, true);
    const manager = await login("meera", MANAGER);
    expect((await call("POST", "/api/twin/propose", {}, manager)).status).toBe(403);
    const owner = await login("owner", OWNER);
    const run = await call("POST", "/api/twin/propose", {}, owner);
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    console.log("twin:", run.body.run.text);
    expect(typeof run.body.run.proposal).toBe("number");
    const list = (await call("GET", "/api/proposals", undefined, owner)).body.proposals as Proposal[];
    const p = list.find((x) => x.id === run.body.run.proposal) as Proposal;
    expect(p).toEqual(expect.objectContaining({ status: "proposed", by: "twin", level: "manager" }));
    expect(p.change.lever).toBe("routing");
    expect(p.rehearsal?.rehearsed).toBe(true);
    if (p.rehearsal?.rehearsed) {
      const f = p.rehearsal.forecast;
      expect(f.after.p90Ms).toBeLessThanOrEqual(f.before.p90Ms * 0.9);
      expect(f.after.throughput).toBeGreaterThanOrEqual(f.before.throughput);
    }
    expect(p.why).not.toMatch(/Meera|owner's name/);
    expect(p.evidence.length).toBeGreaterThan(0);
    // Nothing applied: momos are still made at the tea counter.
    const stations = (await call("GET", "/api/config/stations", undefined, owner)).body.body as {
      id: string;
      categories: string[];
    }[];
    expect(stations.find((s) => s.id === "tea")?.categories).toContain("momos");
    // One audit row per run, of kind twin, `to` exactly {text, figures}, naming its proposal.
    const rows = await twinRows(owner);
    expect(rows).toHaveLength(1);
    const row = rows[0] as { to: { text: string; figures: Record<string, number> }; proposal?: number };
    expect(Object.keys(row.to).sort()).toEqual(["figures", "text"]);
    expect(typeof row.to.text).toBe("string");
    for (const v of Object.values(row.to.figures)) expect(typeof v).toBe("number");
    expect(row.proposal).toBe(p.id);
    // Asked again the same day, it notices it is still waiting and proposes nothing new.
    const again = await call("POST", "/api/twin/propose", {}, owner);
    expect(again.body.run.proposal).toBeUndefined();
    expect(again.body.run.text).toMatch(/Still waiting for the owner/);
    const after = (await call("GET", "/api/proposals", undefined, owner)).body.proposals as Proposal[];
    expect(after.filter((x) => x.by === "twin")).toHaveLength(1);
    expect(await twinRows(owner)).toHaveLength(2);
  });

  test("a business with nothing worth moving gets a noticed record and no proposal", async () => {
    boot(fine, true);
    const owner = await login("owner", OWNER);
    const run = await call("POST", "/api/twin/propose", {}, owner);
    console.log("twin:", run.body.run.text);
    expect(run.body.run.proposal).toBeUndefined();
    expect(run.body.run.text).toMatch(/^Checked \d+ changes against the last 3 days: none/);
    expect(run.body.run.figures.beforeP90Ms).toBeGreaterThan(0);
    expect((await call("GET", "/api/proposals", undefined, owner)).body.proposals).toHaveLength(0);
    const rows = await twinRows(owner);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.to).toEqual({ text: run.body.run.text, figures: run.body.run.figures });
  });

  test("the demo's hourly pass runs the twin once per new day of log", () => {
    boot(fine, true);
    app.runTwin();
    app.runTwin();
    expect(store.auditTrail(10, "twin")).toHaveLength(1);
    now += DAY;
    topUpDemo(store, { config: fine, rush, now, upi: false });
    app.runTwin();
    expect(store.auditTrail(10, "twin")).toHaveLength(2);
  });
});

describe("measured after approval", { timeout: 240_000 }, () => {
  test("an approved, rehearsed proposal carries what the log shows over its 7 days, and the forecast error is derivable", async () => {
    boot(misrouted, true);
    let owner = await login("owner", OWNER);
    const run = await call("POST", "/api/twin/propose", {}, owner);
    const id = run.body.run.proposal as number;
    const approved = await call("POST", `/api/proposals/${id}/approve`, {}, owner);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    // Eight days of business go by under the approved routing; the demo tops them up through the model.
    const zone = misrouted.business.timeZone;
    now = instantOn(zone, Date.UTC(2026, 11, 14, 12), 8, 0);
    // A week on, the owner signs in again (sessions expire).
    owner = await login("owner", OWNER);
    const changed = (await call("GET", "/api/config/stations", undefined, owner)).body.body;
    const live = loadConfig({ ...raw, stations: changed });
    topUpDemo(store, { config: live, rush, now, upi: false });
    const list = (await call("GET", "/api/proposals", undefined, owner)).body.proposals as Proposal[];
    const p = list.find((x) => x.id === id) as Proposal;
    expect(p.after).toBeDefined();
    expect(p.measured?.days).toHaveLength(7);
    expect(p.measured?.p90Ms).toBeGreaterThan(0);
    expect(p.measured?.throughput).toBeGreaterThan(0);
    if (p.rehearsal?.rehearsed && p.measured !== undefined) {
      const error = forecastError(p.rehearsal.forecast, p.measured);
      console.log(
        `predicted p90 ${p.rehearsal.forecast.after.p90Ms} ms, measured ${p.measured.p90Ms} ms: off by ${(error * 100).toFixed(0)}%`,
      );
      expect(error).toBeGreaterThanOrEqual(0);
    } else throw new Error("expected a rehearsed and measured proposal");
  });
});
