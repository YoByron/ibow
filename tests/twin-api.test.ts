/**
 * The twin's public page and timeline (D-125, D-126): behind `features.twinPage`, off unless the owner turns it on and on
 * in a demo; `GET /api/twin/timeline` needs no session, names no person, carries no money, and is cached.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { DEFAULT_THEME } from "../src/core/theme.ts";
import { type App, createApp } from "../src/server/app.ts";
import { hashPin } from "../src/server/auth.ts";
import { loadClient } from "../src/server/static.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { TEST_PIN_COST } from "./support/auth.ts";
import { loadSample } from "./support/samples.ts";

const config = loadSample("tea-house");
const OWNER = "908172";
const MANAGER = "445577";
const MIN = 60_000;
const t0 = Date.UTC(2026, 11, 1, 6, 0);
const dir = mkdtempSync(join(tmpdir(), "ibow-twin-"));
writeFileSync(join(dir, "index.html"), "<!doctype html><title>ibow</title>");
writeFileSync(join(dir, "build.txt"), "abc123def456\n");
writeFileSync(join(dir, "twin.html"), "<!doctype html><title>The twin</title>");
writeFileSync(join(dir, "twin.js"), "console.log('twin');");
writeFileSync(join(dir, "twin.css"), "body{}");
mkdirSync(join(dir, "twin"));
writeFileSync(join(dir, "twin", "season.json"), "{}");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let ownerHash = "";
let managerHash = "";
let store: Store;
let app: App;
let now = t0;
beforeAll(async () => {
  ownerHash = await hashPin(OWNER, TEST_PIN_COST);
  managerHash = await hashPin(MANAGER, TEST_PIN_COST);
});
afterEach(() => (store as Store | undefined)?.close());

function boot(demo = false): void {
  now = t0;
  store = openStore(":memory:");
  store.putStaff({ id: "meera", name: "Meera", pinHash: managerHash, role: "manager" });
  app = createApp({
    config,
    store,
    ownerPinHash: ownerHash,
    look: { theme: DEFAULT_THEME, strings: {}, media: new Map(), imageOrigins: [] },
    client: loadClient(dir),
    now: () => now,
    ...(demo
      ? { demo: { pins: { owner: "111111", counter: "1111", station: "2222", manager: "3333", admin: "444444" } } }
      : {}),
  });
}

async function call(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await app.http.request(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown = {};
  try {
    json = JSON.parse(text);
  } catch {}
  return {
    status: res.status,
    // biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
    body: json as any,
    text,
    headers: res.headers,
    cookie: res.headers.get("set-cookie")?.split(";")[0],
  };
}
const login = async (user: string, pin: string) => (await call("POST", "/api/login", { user, pin })).cookie as string;
const PAGE = ["/twin", "/twin.html", "/twin.js", "/twin.css", "/twin/season.json"];

describe("the twin page's switch", () => {
  test("off by default: the page, its files and the timeline are 404s", async () => {
    boot();
    for (const path of [...PAGE, "/api/twin/timeline"]) expect((await call("GET", path)).status, path).toBe(404);
  });

  test("the owner turns it on as a look flag, audited; a demo has it on from the start", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const flags = (await call("GET", "/api/flags", undefined, owner)).body.flags as { key: string; value: unknown }[];
    expect(flags.find((f) => f.key === "features.twinPage")?.value).toBe(false);
    expect((await call("PUT", "/api/flags/features.twinPage", { value: true }, owner)).status).toBe(200);
    for (const path of [...PAGE, "/api/twin/timeline"]) expect((await call("GET", path)).status, path).toBe(200);
    expect((await call("GET", "/twin")).headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(store.auditTrail(5, "flag").some((a) => a.key === "features.twinPage" && a.to === true)).toBe(true);
    store.close();
    boot(true);
    expect((await call("GET", "/twin")).status).toBe(200);
    expect((await call("GET", "/api/twin/timeline")).body).toEqual({ entries: [] });
  });

  test("no proposal may switch it: what is made public is a person's own decision", async () => {
    boot();
    const owner = await login("owner", OWNER);
    const made = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "flag", target: "features.twinPage", to: true }, why: "show the world" },
      owner,
    );
    expect(made.status).toBe(400);
    expect(made.body.error).toBe("never_lever");
  });
});

describe("the timeline", () => {
  async function seeded() {
    boot(true);
    const manager = await login("meera", MANAGER);
    const made = await call(
      "POST",
      "/api/proposals",
      { change: { lever: "availability", target: "masala-soda", to: false }, why: "Meera: the soda machine is down" },
      manager,
    );
    const id = made.body.proposal.id as number;
    const p = store.proposal(id);
    if (p === undefined) throw new Error("expected the stored proposal");
    store.saveProposal({
      ...p,
      rehearsal: {
        rehearsed: true,
        forecast: {
          basis: { days: ["2026-11-30"], tickets: 300, calibrated: true },
          seeds: [1],
          station: "kitchen",
          before: { p50Ms: 6 * MIN, p90Ms: 12 * MIN, throughput: 300 },
          after: { p50Ms: 5 * MIN, p90Ms: 9 * MIN, throughput: 300 },
          p90RangeMs: [8 * MIN, 10 * MIN],
        },
      },
    });
    now += MIN;
    store.addAudit({
      at: now,
      by: "twin",
      level: "owner",
      kind: "twin" as never,
      key: "noticed",
      from: null,
      to: { text: "Snacks wait longest at the kitchen around 1 PM.", figures: { p90Min: 12 } },
    });
    return id;
  }

  test("public, built from the proposals and the twin's notes, a role at most, no reason and no money", async () => {
    const id = await seeded();
    const owner = await login("owner", OWNER);
    now += MIN;
    expect((await call("POST", `/api/proposals/${id}/approve`, undefined, owner)).status).toBe(200);
    now += 10 * MIN;
    const res = await call("GET", "/api/twin/timeline");
    expect(res.status).toBe(200);
    const kinds = res.body.entries.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(["decided", "noticed", "proposed"]);
    expect(res.body.entries[2].text).toContain("A manager proposed Masala Soda off the menu.");
    expect(res.body.entries[2].text).toContain("Most affected: Kitchen.");
    for (const word of ["meera", "Meera", "soda machine", "₹", 'owner"', 'by"']) expect(res.text).not.toContain(word);
  });

  test("limit: 50 by default, at most 100, a whole number; anything else says what was expected", async () => {
    await seeded();
    expect((await call("GET", "/api/twin/timeline?limit=1")).body.entries).toHaveLength(1);
    for (const bad of ["0", "101", "x", "2.5"]) {
      const r = await call("GET", `/api/twin/timeline?limit=${bad}`);
      expect(r.status, bad).toBe(400);
      expect(r.body).toEqual({
        error: "bad_limit",
        message: `bad_limit: limit: expected a whole number from 1 to 100, found ${bad}`,
      });
    }
  });

  test("cached: an unchanged trail reads one audit row per request, a change or five minutes rebuilds it", async () => {
    await seeded();
    let reads = 0;
    const proposals = store.proposals.bind(store);
    store.proposals = (limit) => {
      reads++;
      return proposals(limit);
    };
    await call("GET", "/api/twin/timeline");
    await call("GET", "/api/twin/timeline");
    expect(reads).toBe(1);
    store.addAudit({
      at: now,
      by: "twin",
      level: "owner",
      kind: "twin" as never,
      key: "noticed",
      from: null,
      to: { text: "Busy." },
    });
    expect((await call("GET", "/api/twin/timeline")).body.entries[0].text).toBe("Busy.");
    expect(reads).toBe(2);
    now += 5 * MIN + 1;
    await call("GET", "/api/twin/timeline");
    expect(reads).toBe(3);
  });
});
