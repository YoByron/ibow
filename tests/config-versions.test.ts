/**
 * Catalog and stations as versioned run-time data (D-113): seeded from the files, each change checked by the files'
 * parsers and stored as a new version with who, when and why; any version restored; one audit trail (D-114).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type Catalog, ConfigError, loadConfig, parseCatalog, parseStations } from "../src/core/config.ts";
import { openLiveConfig } from "../src/server/config-versions.ts";
import { openStore } from "../src/store/node.ts";
import type { Store } from "../src/store/store.ts";
import { loadSample, sampleRaw } from "./support/samples.ts";

const SAMPLES = ["tea-house", "coffee-cart", "food-truck", "bakery", "service-desk", "garden-cafe"];
const owner = { user: "owner", role: "owner" as const };
let store: Store | undefined;
afterEach(() => store?.close());
let t = Date.UTC(2026, 11, 23, 10, 0);
const now = () => t;

function priced(catalog: Catalog, price: number): Catalog {
  const [first, ...rest] = catalog.categories;
  if (first === undefined) throw new Error("expected a category");
  const [item, ...items] = first.items;
  if (item === undefined) throw new Error("expected an item");
  const { variants: _sizes, ...single } = item;
  return { ...catalog, categories: [{ ...first, items: [{ ...single, price }, ...items] }, ...rest] };
}

describe("a parsed catalog and stations parse again to themselves, so a version can be stored as parsed", () => {
  test.each(SAMPLES)("%s", (sample) => {
    const config = loadSample(sample);
    const again = parseCatalog(JSON.parse(JSON.stringify(config.catalog)));
    expect(again).toEqual(config.catalog);
    expect(parseStations(JSON.parse(JSON.stringify(config.stations)), again)).toEqual(config.stations);
  });
});

describe("the live config", () => {
  test("a first boot seeds version 1 of each from the files, and a second boot adds nothing", () => {
    store = openStore(":memory:");
    const boot = loadSample("tea-house");
    const live = openLiveConfig(boot, store, { now });
    expect(live.version("catalog")).toBe(1);
    expect(live.version("stations")).toBe(1);
    expect(store.configVersions("catalog", 10)).toEqual([
      expect.objectContaining({ version: 1, by: "files", source: "file", why: "seeded from catalog.json" }),
    ]);
    openLiveConfig(boot, store, { now });
    expect(store.configVersions("catalog", 10)).toHaveLength(1);
    expect(store.auditTrail(10).map((a) => `${a.kind} ${a.key}`)).toEqual(["stations v1", "catalog v1"]);
  });

  test("a catalog change is versioned with who, when and why, put in force, and an older version restored", () => {
    store = openStore(":memory:");
    const boot = loadSample("tea-house");
    const live = openLiveConfig(boot, store, { now });
    const first = boot.catalog.categories[0]?.items[0];
    t += 60_000;
    const v2 = live.save("catalog", priced(boot.catalog, 4500), owner, { source: "person", why: "winter price" }, t);
    expect(v2).toEqual(
      expect.objectContaining({ kind: "catalog", version: 2, by: "owner", level: "owner", why: "winter price", at: t }),
    );
    expect(live.config().items.get(first?.id as string)?.item.price).toBe(4500);
    // Stored, so a restart keeps it in force.
    const again = openLiveConfig(boot, store, { now });
    expect(again.version("catalog")).toBe(2);
    expect(again.config().items.get(first?.id as string)?.item.price).toBe(4500);
    // Restoring version 1 is version 3, with version 1's body.
    const v3 = live.restore("catalog", 1, owner, undefined, t);
    expect(v3).toEqual(expect.objectContaining({ version: 3, source: "restore", why: "restored version 1" }));
    expect(live.config().items.get(first?.id as string)?.item).toEqual(first);
    expect(live.config().items.get(first?.id as string)?.item.price).toBeUndefined();
    expect(store.auditTrail(3, "catalog").map((a) => [a.key, a.from, a.to, a.why])).toEqual([
      ["v3", 2, 3, "restored version 1"],
      ["v2", 1, 2, "winter price"],
      ["v1", null, 1, "seeded from catalog.json"],
    ]);
  });

  test("an invalid change is refused with what was expected, what was found and where, and nothing is stored", () => {
    store = openStore(":memory:");
    const boot = loadSample("tea-house");
    const live = openLiveConfig(boot, store, { now });
    const bad = (): unknown => live.save("catalog", priced(boot.catalog, -5), owner, { source: "person" }, t);
    expect(bad).toThrow(ConfigError);
    expect(bad).toThrow(
      /catalog: categories\[0\]\.items\[0\]\.price: expected a price in integer minor units .* found number -5/,
    );
    // A catalog without a category some station prepares, or stations missing one, don't fit together.
    const [, ...rest] = boot.catalog.categories;
    expect(() => live.save("catalog", { ...boot.catalog, categories: rest }, owner, { source: "person" }, t)).toThrow(
      /stations version 1: \[0\]\.categories\[0\]: expected a category id from the catalog, found "tea-coffee"/,
    );
    expect(() => live.save("stations", boot.stations.slice(1), owner, { source: "person" }, t)).toThrow(
      /stations: \(root\): expected a station for every catalog category, found no station for "tea-coffee"/,
    );
    expect(store.configVersions("catalog", 10)).toHaveLength(1);
    expect(store.configVersions("stations", 10)).toHaveLength(1);
    expect(live.version("catalog")).toBe(1);
  });

  test("an item photo the install can't serve is refused", () => {
    store = openStore(":memory:");
    const boot = loadSample("tea-house");
    const live = openLiveConfig(boot, store, {
      now,
      imageProblem: (ref) => (ref === "new.jpg" ? "an image file bundled with the config" : undefined),
    });
    const [cat, ...rest] = boot.catalog.categories;
    const items = [{ ...(cat?.items[0] as object), image: "new.jpg" } as never, ...(cat?.items.slice(1) ?? [])];
    expect(() =>
      live.save(
        "catalog",
        { ...boot.catalog, categories: [{ ...cat, items } as never, ...rest] },
        owner,
        { source: "person" },
        t,
      ),
    ).toThrow(/expected an image file bundled with the config, found "new.jpg"/);
  });

  test("a config file changed on disk becomes the newest version; the run-time one before it stays restorable", () => {
    const dir = mkdtempSync(join(tmpdir(), "ibow-versions-"));
    try {
      const path = join(dir, "ibow.db");
      store = openStore(path);
      const boot = loadSample("tea-house");
      openLiveConfig(boot, store, { now }).save("catalog", priced(boot.catalog, 4500), owner, { source: "person" }, t);
      store.close();
      store = openStore(path);
      const edited = loadConfig({ ...sampleRaw("tea-house"), catalog: priced(boot.catalog, 3900) });
      const live = openLiveConfig(edited, store, { now });
      expect(live.version("catalog")).toBe(3);
      expect(store.configVersions("catalog", 1)[0]).toEqual(
        expect.objectContaining({ source: "file", why: "catalog.json changed" }),
      );
      expect(live.config().catalog.categories[0]?.items[0]?.price).toBe(3900);
      live.restore("catalog", 2, owner, "keep the run-time price", t);
      expect(live.config().catalog.categories[0]?.items[0]?.price).toBe(4500);
    } finally {
      store?.close();
      store = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restoring a version that doesn't exist says so", () => {
    store = openStore(":memory:");
    const live = openLiveConfig(loadSample("tea-house"), store, { now });
    expect(() => live.restore("stations", 9, owner, undefined, t)).toThrow(
      /expected a stored stations version, found 9/,
    );
  });
});
