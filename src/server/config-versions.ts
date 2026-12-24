/**
 * Catalog and stations as versioned run-time data (D-113). The config files are the seed: at boot a file whose content
 * differs from the newest version taken from it becomes a new version (the first boot seeds version 1); after that the
 * newest version of each kind is in force. Every change is checked by the files' own parsers (`parseCatalog`,
 * `parseStations`) against the other kind in force, stored as a new version with who, when and why, and audited; any
 * version can be restored, as a new version. Held in memory by the one writer, so no request reads it from the store.
 */

import {
  type Catalog,
  type Config,
  ConfigError,
  parseCatalog,
  parseStations,
  type Station,
  withCatalog,
} from "../core/config.ts";
import type { Level } from "../core/levels.ts";
import type { ConfigKind, ConfigSource, ConfigVersion, Store } from "../store/store.ts";

export const CONFIG_KINDS: readonly ConfigKind[] = ["catalog", "stations"];
const FILE: Record<ConfigKind, string> = { catalog: "catalog.json", stations: "stations.json" };

export interface Actor {
  user: string;
  role: Level;
}

export interface Note {
  source: ConfigSource;
  why?: string;
  proposal?: number;
}

export interface LiveConfig {
  /** The config in force: the boot config with the newest catalog and stations. */
  config(): Config;
  /** The version in force of a kind. */
  version(kind: ConfigKind): number;
  /** The body in force of a kind, as a file would hold it (the export). */
  body(kind: ConfigKind): Catalog | Station[];
  /** Checks a new body, stores it as a new version and puts it in force; throws `ConfigError` saying what and where. */
  save(kind: ConfigKind, raw: unknown, by: Actor, note: Note, at: number): ConfigVersion;
  /** Puts an older version back in force, as a new version; it is checked again against the other kind in force. */
  restore(kind: ConfigKind, version: number, by: Actor, why: string | undefined, at: number): ConfigVersion;
}

export interface LiveConfigOptions {
  /** Says why an item photo can't be served (not bundled, or an https origin the policy doesn't admit), or undefined. */
  imageProblem?: (ref: string) => string | undefined;
  now: () => number;
}

/** Thrown for a version that doesn't exist. */
export class NoSuchVersion extends Error {
  constructor(kind: ConfigKind, version: number) {
    super(`no_such_version: expected a stored ${kind} version, found ${version}`);
    this.name = "NoSuchVersion";
  }
}

export function openLiveConfig(boot: Config, store: Store, opts: LiveConfigOptions): LiveConfig {
  const files: Record<ConfigKind, string> = {
    catalog: JSON.stringify(boot.catalog),
    stations: JSON.stringify(boot.stations),
  };
  // The files are the seed: a first boot, or a file changed since, becomes the newest version.
  for (const kind of CONFIG_KINDS) {
    const seeded = store.latestConfig(kind, "file");
    if (seeded?.body === files[kind]) continue;
    store.addConfigVersion({
      kind,
      at: opts.now(),
      by: "files",
      level: "admin",
      source: "file",
      why: seeded === undefined ? `seeded from ${FILE[kind]}` : `${FILE[kind]} changed`,
      body: files[kind],
    });
    if (seeded !== undefined) console.warn(`ibow: ${FILE[kind]} changed since it was last read; it is in force now`);
  }
  const latest = (kind: ConfigKind) => store.latestConfig(kind) as ConfigVersion & { body: string };
  const inForce = { catalog: latest("catalog"), stations: latest("stations") };
  let catalog: Catalog;
  let stations: Station[];
  try {
    catalog = checkCatalog(JSON.parse(inForce.catalog.body), `catalog version ${inForce.catalog.version}`);
    stations = parseStations(
      JSON.parse(inForce.stations.body),
      catalog,
      `stations version ${inForce.stations.version}`,
    );
  } catch (e) {
    throw new Error(
      `ibow: the catalog and stations in force don't fit together (${(e as Error).message}); expected stations version ${inForce.stations.version} (by ${inForce.stations.by}) to cover catalog version ${inForce.catalog.version}; edit stations.json to fit and start again, or restore a stations version that fits`,
    );
  }
  let config = withCatalog(boot, catalog, stations);
  const versions: Record<ConfigKind, number> = {
    catalog: inForce.catalog.version,
    stations: inForce.stations.version,
  };

  function checkCatalog(raw: unknown, file: string): Catalog {
    const parsed = parseCatalog(raw, file);
    for (const c of parsed.categories) {
      for (const item of c.items) {
        if (item.image === undefined) continue;
        const problem = opts.imageProblem?.(item.image);
        if (problem !== undefined)
          throw new ConfigError(file, `item ${item.id}.image`, problem, JSON.stringify(item.image));
      }
    }
    return parsed;
  }

  /** Both kinds checked together, the changed one from `raw`; returns them, or throws `ConfigError`. */
  function check(kind: ConfigKind, raw: unknown, where: string): { catalog: Catalog; stations: Station[] } {
    if (kind === "catalog") {
      const next = checkCatalog(raw, where);
      return { catalog: next, stations: parseStations(config.stations, next, `stations version ${versions.stations}`) };
    }
    return { catalog: config.catalog, stations: parseStations(raw, config.catalog, where) };
  }

  function put(kind: ConfigKind, raw: unknown, by: Actor, note: Note, at: number): ConfigVersion {
    const next = check(kind, raw, kind);
    const body = kind === "catalog" ? next.catalog : next.stations;
    const v = store.addConfigVersion({
      kind,
      at,
      by: by.user,
      level: by.role,
      source: note.source,
      ...(note.why === undefined ? {} : { why: note.why }),
      ...(note.proposal === undefined ? {} : { proposal: note.proposal }),
      body: JSON.stringify(body),
    });
    config = withCatalog(config, next.catalog, next.stations);
    versions[kind] = v.version;
    return v;
  }

  return {
    config: () => config,
    version: (kind) => versions[kind],
    body: (kind) => (kind === "catalog" ? config.catalog : config.stations),
    save: put,
    restore(kind, version, by, why, at) {
      const old = store.configVersion(kind, version);
      if (old === undefined) throw new NoSuchVersion(kind, version);
      return put(kind, JSON.parse(old.body), by, { source: "restore", why: why ?? `restored version ${version}` }, at);
    },
  };
}
