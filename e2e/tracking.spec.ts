import { devices, expect, test as base, type Page, type Request } from "./throttle";

// M4.1 storefront beacons (FR31–33, M4 plan §4.3 D1, D2, exit criterion 1). Writes `events` and `track:`
// `rate_limits` rows to the development branch (plan D12, W4): every test is its own visitor.
if (process.env.PLAYWRIGHT_BASE_URL) {
  throw new Error("e2e/tracking.spec.ts writes events: it runs only against the local dev server, never PLAYWRIGHT_BASE_URL");
}

const runId = Date.now().toString(36);
// Not the config's headless-marked default: this visitor must pass the bot filter.
const test = base.extend({
  userAgent: async ({}, provide, info) => provide(`${devices["Desktop Chrome"].userAgent} kagumi-e2e/${info.testId}-${runId}`),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const card = (page: Page, name: string) =>
  page.locator("#menu").getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });

/** Every request to /api/t the page sends, in order. */
function beacons(page: Page) {
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/t") sent.push(request);
  });
  return sent;
}

const bodies = (sent: Request[]) => sent.map((request) => JSON.parse(request.postData() ?? "null"));

test("a load, a detail open and two adds each send one beacon with the plan body, answered 204 (K1, C2)", async ({ page }) => {
  const sent = beacons(page);
  await page.goto("/");
  await expect.poll(() => sent.length).toBe(1);

  // A click before hydration does nothing, so it is repeated until the dialog shows.
  const dialog = page.getByRole("dialog", { name: "Kastengel", exact: true });
  await expect(async () => {
    await card(page, "Kastengel").getByRole("button", { name: "Lihat detail Kastengel", exact: true }).click();
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect.poll(() => sent.length).toBe(2);

  await dialog.getByRole("button", { name: "Tambah ke keranjang", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => sent.length).toBe(3);

  await card(page, "Kastengel").getByRole("button", { name: /Di keranjang/ }).click();
  await expect.poll(() => sent.length).toBe(4);

  const [view, detail, add, again] = bodies(sent);
  expect(view).toEqual({ type: "page_view" });
  expect(detail).toEqual({ type: "product_view", productId: expect.stringMatching(UUID) });
  expect(add).toEqual({ type: "add_to_cart", productId: detail.productId });
  expect(again).toEqual(add);
  for (const request of sent) {
    expect(request.method()).toBe("POST");
    expect((await request.response())?.status()).toBe(204);
  }
  // Nothing more arrives late (a second page_view from a double effect, for one).
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(4);
});

test("closing the detail and changing quantities in the cart send nothing (D2)", async ({ page }) => {
  const sent = beacons(page);
  await page.goto("/");
  await expect.poll(() => sent.length).toBe(1);
  await expect(async () => {
    await card(page, "Kastengel").getByRole("button", { name: /Tambah ke keranjang/ }).click();
    await expect(card(page, "Kastengel").getByRole("button", { name: /Di keranjang/ })).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect.poll(() => sent.length).toBe(2);

  await page.getByRole("button", { name: /^Buka keranjang/ }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Tambah Kastengel", exact: true }).click();
  await expect(sheet.getByRole("group", { name: "Jumlah" }).locator("output")).toHaveText("2");
  await sheet.getByRole("button", { name: "Kurangi Kastengel", exact: true }).click();
  await expect(sheet.getByRole("group", { name: "Jumlah" }).locator("output")).toHaveText("1");
  await page.waitForTimeout(500);
  expect(bodies(sent).map((body) => body.type)).toEqual(["page_view", "add_to_cart"]);
});
