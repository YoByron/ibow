// The business's twin, from the command line (M18).
//   npm run twin -- calibrate                         (yesterday, ./data/ibow.db, ./config)
//   npm run twin -- calibrate --day 2026-12-01 --data ./demo-data --config samples/tea-house [--seed 7] [--json]
// Reads the operational log of one business day, estimates each station's staff and each item's work time (or takes
// them from stations.json and the catalog where given), replays the day in the station model and reports simulated
// against real p50 and p90 order-to-ready per station. Reads only; the exit code is 0 within tolerance, 2 outside.
//   npm run twin -- season [--sample tea-house] [--seeds 1-20] [--days 30] [--out docs/twin/season.json]
// Generates one scenario per seed, a sample business with one hidden bottleneck, runs each three ways (no change, the
// rule-based baseline, the twin) and prints and writes the SeasonReport against D-120's mark; exit 0 pass, 2 fail.
// Seeds from 1000 on are held out for review (D-120).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { addDays } from "../src/core/calendar.ts";
import { loadConfig } from "../src/core/config.ts";
import { localTime } from "../src/core/insights.ts";
import type { DemoRush } from "../src/demo/seed.ts";
import { formatCalibration } from "../src/sim/calibrate.ts";
import { formatSeason, season } from "../src/sim/season.ts";
import { calibrateDay } from "../src/sim/twin.ts";
import { openStore } from "../src/store/node.ts";

const USAGE = [
  "usage: npm run twin -- calibrate [--day YYYY-MM-DD] [--data <dir>] [--config <dir>] [--seed <n>] [--json]",
  "       npm run twin -- season [--sample tea-house] [--seeds 1-20] [--days 30] [--out docs/twin/season.json]",
].join("\n");

function fail(message: string): never {
  console.error(`twin: ${message}\n${USAGE}`);
  process.exit(1);
}

const [command, ...rest] = process.argv.slice(2);
if (command !== "calibrate" && command !== "season") {
  fail(`expected the command calibrate or season, found ${JSON.stringify(command ?? "nothing")}`);
}
const VALUED =
  command === "season" ? ["--sample", "--seeds", "--days", "--out"] : ["--day", "--data", "--config", "--seed"];
const opts: Record<string, string> = {};
let json = false;
for (let i = 0; i < rest.length; i++) {
  const a = rest[i] as string;
  if (a === "--json" && command === "calibrate") json = true;
  else if (VALUED.includes(a)) {
    const v = rest[++i];
    if (v === undefined) fail(`expected a value after ${a}, found none`);
    opts[a.slice(2)] = v;
  } else
    fail(
      `expected one of ${VALUED.join(", ")}${command === "calibrate" ? ", --json" : ""}, found ${JSON.stringify(a)}`,
    );
}

if (command === "season") {
  const sample = opts.sample ?? "tea-house";
  const dir = resolve("samples", sample);
  if (!existsSync(join(dir, "rush.json"))) fail(`expected a sample with a rush.json at ${dir}, found none`);
  const m = /^(\d+)(?:-(\d+))?$/.exec(opts.seeds ?? "1-20");
  if (m === null) fail(`expected --seeds as N or N-M, found ${JSON.stringify(opts.seeds)}`);
  const from = Number(m[1]);
  const to = Number(m[2] ?? m[1]);
  if (to < from || to - from > 999) fail(`expected --seeds from low to high, at most 1000, found ${opts.seeds}`);
  const days = Number(opts.days ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > 365) fail(`expected --days from 1 to 365, found ${opts.days}`);
  const file = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown;
  const raw = {
    business: file("business.json"),
    catalog: file("catalog.json"),
    stations: file("stations.json"),
    ...(existsSync(join(dir, "spots.json")) ? { spots: file("spots.json") } : {}),
  };
  const seeds = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  try {
    const report = season(raw, file("rush.json") as DemoRush, { sample, seeds, days });
    console.log(formatSeason(report));
    const out = resolve(opts.out ?? "docs/twin/season.json");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Written to ${out}`);
    process.exit(report.pass ? 0 : 2);
  } catch (e) {
    fail((e as Error).message);
  }
}

const configDir = resolve(opts.config ?? process.env.CONFIG_DIR ?? "./config");
const read = (file: string, optional = false): unknown => {
  const path = join(configDir, file);
  if (optional && !existsSync(path)) return undefined;
  if (!existsSync(path)) fail(`expected ${file} in the config folder ${configDir}, found none; pass --config <dir>`);
  return JSON.parse(readFileSync(path, "utf8"));
};
const config = loadConfig({
  business: read("business.json"),
  catalog: read("catalog.json"),
  stations: read("stations.json"),
  spots: read("spots.json", true),
});
const dbPath = join(resolve(opts.data ?? process.env.DATA_DIR ?? "./data"), "ibow.db");
if (!existsSync(dbPath)) fail(`expected a database at ${dbPath}, found none; pass --data <dir>`);
const zone = config.business.timeZone;
const day = opts.day ?? addDays(localTime(Date.now(), zone).day, -1);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail(`expected --day as YYYY-MM-DD, found ${JSON.stringify(day)}`);
const seed = opts.seed === undefined ? 1 : Number(opts.seed);
if (!Number.isInteger(seed)) fail(`expected --seed as a whole number, found ${JSON.stringify(opts.seed)}`);

const store = openStore(dbPath);
try {
  store.useTimeZone(zone);
  const c = calibrateDay(store, config, day, seed);
  if (json) {
    const { estimate, ...report } = c;
    console.log(JSON.stringify({ day, ...report, items: estimate.items }, null, 2));
  } else console.log(formatCalibration(day, c));
  process.exitCode = c.within ? 0 : 2;
} catch (e) {
  fail((e as Error).message);
} finally {
  store.close();
}
