/** M17 checkpoint: a guest who orders twice keeps both, across a closed page, and a kiosk keeps none (D-107). */

import { expect, test } from "@playwright/test";
import { addSized } from "./helpers.ts";
import { type RunningServer, startServer } from "./server.ts";

let server: RunningServer | undefined;
test.afterEach(async () => {
  await server?.stop();
  server = undefined;
});

const phone = { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } };

test("a guest places two orders, orders more, closes the page and sees both live under My orders", async ({
  browser,
}) => {
  server = await startServer("tea-house");
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  await page.goto(`${server.base}/`);

  await addSized(page, "House Special Chai", "M");
  await page.getByTestId("cart-bar").click();
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByTestId("token")).toHaveText("#1");

  // "Order more" keeps the first order.
  await page.getByRole("link", { name: "Order more" }).click();
  await addSized(page, "House Special Chai", "M");
  await page.getByTestId("cart-bar").click();
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByTestId("token")).toHaveText("#2");

  // Closing the page loses the tab's storage; the phone's own remains.
  await page.close();
  const again = await context.newPage();
  await again.goto(`${server.base}/`);
  const card = again.getByTestId("quick-token");
  await expect(card).toContainText("2 orders");
  await again.getByRole("link", { name: "Track" }).click();
  await expect(again).toHaveURL(/#\/orders$/);
  const orders = again.getByTestId("my-order");
  await expect(orders).toHaveCount(2);
  await expect(orders.first().getByTestId("my-order-token")).toHaveText("#2");
  await expect(orders.first().getByTestId("my-order-status")).toBeVisible();
  await expect(orders.first()).toContainText("Track ›");
  await expect(orders.nth(1).getByTestId("my-order-token")).toHaveText("#1");
  await expect(again.getByTestId("total-today")).toHaveText("₹60");
  await expect(again.getByTestId("total-paid")).toHaveText("₹0");
  await expect(again.getByTestId("total-left")).toHaveText("₹60");

  // Tapping one opens its own track page.
  await orders.nth(1).getByRole("link").click();
  await expect(again.getByTestId("token")).toHaveText("#1");
});

test("a kiosk keeps no orders and shows no My orders", async ({ page }) => {
  server = await startServer("coffee-cart");
  await page.goto(`${server.base}/?kiosk=1&reset=3`);
  await addSized(page, "Espresso", "S");
  await page.getByTestId("cart-bar").click();
  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByTestId("token")).toHaveText("#1");
  await expect(page.getByTestId("token")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId("quick-token")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Track" })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.length + localStorage.length)).toBe(0);
  await page.goto(`${server.base}/?kiosk=1#/orders`);
  await expect(page.getByTestId("my-orders")).toHaveCount(0);
});
