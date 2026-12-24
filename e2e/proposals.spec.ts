/**
 * M19 checkpoint in the browser (D-116): a manager's proposal waits on the owner's Proposals tab; the owner approves it
 * and an open storefront changes without a reload, then reverts it and the storefront changes back.
 */

import { expect, test } from "@playwright/test";
import { OWNER_PIN, type RunningServer, startServer } from "./server.ts";

let server: RunningServer | undefined;
test.afterEach(async () => {
  await server?.stop();
  server = undefined;
});

const phone = { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } };

test("the owner approves a proposal, the open storefront follows without a reload, then the owner reverts it", async ({
  browser,
}) => {
  server = await startServer("tea-house");
  const s = server;
  const made = await s.staff("POST", "/api/proposals", {
    change: { lever: "availability", target: "masala-soda", to: false },
    why: "The soda machine is down until tomorrow.",
  });
  expect(made.status).toBe(201);

  const shop = await (await browser.newContext(phone)).newPage();
  await shop.goto(`${s.base}/?catalog=2`);
  const add = shop.getByRole("button", { name: "Add Masala Soda" });
  await expect(add).toBeVisible();

  const page = await (await browser.newContext(phone)).newPage();
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("status of 401")) errors.push(m.text());
  });
  await page.goto(`${s.base}/owner#/proposals`);
  await page.getByLabel("Owner PIN").fill(OWNER_PIN);
  await page.getByRole("button", { name: "Unlock dashboard" }).click();
  const card = page.locator("article.proposal").first();
  await expect(card).toContainText("Masala Soda: off");
  await expect(card).toContainText("The soda machine is down until tomorrow.");
  await expect(card).toContainText("Revert sets it back to: on");
  await expect(card).toHaveAttribute("data-status", "proposed");

  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveAttribute("data-status", "approved");
  await expect(add).toHaveCount(0, { timeout: 8000 });

  await card.getByRole("button", { name: "Revert" }).click();
  await expect(card).toHaveAttribute("data-status", "reverted");
  await expect(add).toBeVisible({ timeout: 8000 });

  // The menu's versions are listed below, the one in use marked.
  await expect(page.getByTestId("catalog-version-1")).toContainText("In use");
  await page.screenshot({ path: "test-results/m19-proposals.png", fullPage: true });
  expect(errors).toEqual([]);
});
