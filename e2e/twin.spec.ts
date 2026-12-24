/**
 * M20 face in the browser (D-125 to D-127): a proposal carrying the twin's rehearsal is shown on the owner's Proposals
 * tab, approved, then shown with what was measured; and the public `/twin` page renders the timeline and the season
 * report, and is a 404 while its switch is off. The rehearsal and the measure are the engine's to write, so the test seeds
 * them straight into the install's database, as the engine would through the store.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page, test } from "@playwright/test";
import { OWNER_PIN, type RunningServer, startServer } from "./server.ts";

let server: RunningServer | undefined;
test.afterEach(async () => {
  await server?.stop();
  server = undefined;
});

const phone = { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } };
const MIN = 60_000;
/** Screenshots land in test-results unless IBOW_SHOTS names another folder. */
const shots = process.env.IBOW_SHOTS ?? "test-results";
mkdirSync(shots, { recursive: true });
const season = readFileSync(join(import.meta.dirname, "..", "tests", "fixtures", "season.json"), "utf8");

const rehearsal = {
  rehearsed: true,
  forecast: {
    basis: {
      days: ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"],
      tickets: 2100,
      calibrated: true,
    },
    seeds: [1, 2, 3, 4, 5],
    station: "kitchen",
    before: { p50Ms: 6 * MIN, p90Ms: 12 * MIN, throughput: 2100 },
    after: { p50Ms: 5 * MIN, p90Ms: 9 * MIN, throughput: 2100 },
    p90RangeMs: [8.5 * MIN, 10 * MIN],
  },
};
const measured = {
  p50Ms: 5.5 * MIN,
  p90Ms: 9.5 * MIN,
  throughput: 2080,
  days: ["d1", "d2", "d3", "d4", "d5", "d6", "d7"],
};

/** Sets fields of a stored proposal's JSON, as the engine does through the store. */
function seed(s: RunningServer, id: number, fields: Record<string, unknown>): void {
  const db = new DatabaseSync(s.database);
  try {
    for (const [k, v] of Object.entries(fields)) {
      db.prepare("UPDATE proposals SET data = json_set(data, ?, json(?)) WHERE id = ?").run(
        `$.${k}`,
        JSON.stringify(v),
        id,
      );
    }
  } finally {
    db.close();
  }
}

function note(s: RunningServer, text: string, figures: Record<string, number>): void {
  const db = new DatabaseSync(s.database);
  try {
    db.prepare(
      "INSERT INTO audit (at, by_user, level, key, from_value, to_value, kind, why, proposal) VALUES (?, 'twin', 'owner', 'noticed', NULL, ?, 'twin', NULL, NULL)",
    ).run(Date.now() - 60 * MIN, JSON.stringify({ text, figures }));
  } finally {
    db.close();
  }
}

async function propose(s: RunningServer): Promise<number> {
  const made = await s.staff("POST", "/api/proposals", {
    change: { lever: "routing", target: "snacks", to: "tea" },
    why: "Snacks queue behind the kitchen's mains at lunch.",
  });
  expect(made.status).toBe(201);
  return (made.body as { proposal: { id: number } }).proposal.id;
}

async function ownerProposals(page: Page, base: string): Promise<void> {
  await page.goto(`${base}/owner#/proposals`);
  await page.getByLabel("Owner PIN").fill(OWNER_PIN);
  await page.getByRole("button", { name: "Unlock dashboard" }).click();
}

test("a rehearsed proposal shows its forecast, is approved, then shows predicted against measured", async ({
  browser,
}) => {
  server = await startServer("tea-house");
  const s = server;
  const id = await propose(s);
  const page = await (await browser.newContext(phone)).newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("status of 401")) errors.push(m.text());
  });
  await ownerProposals(page, s.base);
  const card = page.getByTestId(`proposal-${id}`);
  await expect(card).toHaveAttribute("data-status", "proposed");
  // A Node install rehearses every proposal when it is made (D-122): a forecast, or why there is none yet.
  await expect(card.getByTestId(`rehearsal-${id}`)).toHaveCount(1);
  await page.screenshot({ path: join(shots, "proposals-before.png"), fullPage: true });

  seed(s, id, { by: "twin", rehearsal });
  await page.goto(`${s.base}/owner#/today`);
  await page.goto(`${s.base}/owner#/proposals`);
  const reh = card.getByTestId(`rehearsal-${id}`);
  await expect(reh).toContainText("Rehearsal");
  await expect(reh).toContainText("Long wait (p90)");
  await expect(reh).toContainText("12 → 9 min");
  await expect(reh).toContainText("6 → 5 min");
  await expect(reh).toContainText("Long wait between 8.5 and 10 min over 5 runs");
  await expect(reh).toContainText(/Rehearsed on 7 days, 2,?100 tickets/);
  await expect(reh).toContainText("Most affected: Kitchen");
  await expect(card).toContainText("Proposed by twin");
  await page.screenshot({ path: join(shots, "proposals-after-rehearsal.png"), fullPage: true });

  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveAttribute("data-status", "approved");
  await expect(card.getByTestId(`measured-${id}`)).toHaveCount(0);

  seed(s, id, { measured });
  await page.goto(`${s.base}/owner#/today`);
  await page.goto(`${s.base}/owner#/proposals`);
  const m = card.getByTestId(`measured-${id}`);
  await expect(m).toContainText("Predicted against measured");
  await expect(m).toContainText("Measured over 7 days after approval");
  await expect(m).toContainText("9 → 9.5 min");
  await expect(m).toContainText(/Items made: 2,?100 predicted, 2,?080 measured/);
  await m.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, "proposals-after-measured.png"), fullPage: true });
  expect(errors).toEqual([]);
});

test("/twin is a 404 while its switch is off, then tells the twin's story and the season against the mark", async ({
  browser,
}) => {
  server = await startServer("tea-house");
  const s = server;
  for (const path of ["/twin", "/twin.js", "/api/twin/timeline"]) {
    expect((await fetch(s.base + path)).status, path).toBe(404);
  }
  expect((await s.staff("PUT", "/api/flags/features.twinPage", { value: true })).status).toBe(200);

  const page = await (await browser.newContext(phone)).newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route("**/twin/season.json", (r) => r.fulfill({ status: 404, body: "not found" }));
  await page.goto(`${s.base}/twin`);
  await expect(page.getByRole("heading", { name: "The twin" })).toBeVisible();
  await expect(page.getByTestId("season")).toContainText("No season has been run yet.");
  await expect(page.getByText("Nothing yet.")).toBeVisible();
  await page.screenshot({ path: join(shots, "twin-before.png"), fullPage: true });

  note(s, "Snacks wait longest at the kitchen around 1 PM: p90 12 min.", { p90Min: 12 });
  const id = await propose(s);
  seed(s, id, { by: "twin", rehearsal });
  expect((await s.staff("POST", `/api/proposals/${id}/approve`)).status).toBe(200);
  seed(s, id, { measured });
  // The approval wrote to the audit trail after the seeds above, so the cached timeline is rebuilt with all of them.

  await page.unroute("**/twin/season.json");
  await page.route("**/twin/season.json", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: season }),
  );
  await page.reload();
  const entries = page.getByTestId("twin-entry");
  await expect(entries).toHaveCount(4);
  await expect(entries.nth(0)).toHaveAttribute("data-kind", "measured");
  await expect(entries.nth(0)).toContainText("9 → 9.5 min");
  await expect(page.locator('[data-kind="proposed"]')).toContainText("The twin proposed Snacks made at");
  await expect(page.locator('[data-kind="proposed"]')).toContainText("12 → 9 min");
  await expect(page.locator('[data-kind="noticed"]')).toContainText("Snacks wait longest at the kitchen");
  await expect(page.locator("body")).not.toContainText("lunch");
  await expect(page.locator("body")).not.toContainText("Proposed by");
  const seasonCard = page.getByTestId("season");
  await expect(seasonCard).toContainText("Missed the mark");
  await expect(seasonCard).toContainText("down at least 15%");
  await expect(seasonCard).toContainText("2 of 2");
  await expect(page.getByTestId("scenario")).toHaveCount(2);
  await expect(page.getByTestId("scenario").first()).toContainText("Hidden bottleneck: kitchen");
  await expect(page.getByTestId("scenario").first().locator('[data-way="agent"]')).toContainText("14 min");
  await expect(page.getByTestId("scenario").first().locator('[data-way="agent"]')).toHaveClass("best");
  await page.screenshot({ path: join(shots, "twin-after.png"), fullPage: true });
  expect(errors.filter((e) => !e.includes("404"))).toEqual([]);
});
