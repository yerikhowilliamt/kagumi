import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3000";
const PRODUCT_SPECS = ["**/admin-products.spec.ts", "**/admin-media.spec.ts"];
// M4.1: the "headless" token makes /api/t drop this default visitor's beacons as a bot (M4 plan D12), so only specs
// with their own `kagumi-e2e/…` user agent record events, and the theme tests against production record none.
const userAgent = `${devices["Desktop Chrome"].userAgent} kagumi-e2e-headless`;
const mobile = { ...devices["Desktop Chrome"], userAgent, viewport: { width: 360, height: 800 } };
const desktop = { ...devices["Desktop Chrome"], userAgent };

export default defineConfig({
  testDir: "e2e",
  // M2 plan D14: resets the e2e admin accounts; does nothing when PLAYWRIGHT_BASE_URL is set.
  globalSetup: "./e2e/global-setup.ts",
  use: { baseURL },
  // M5.7: a server result may take the app's own budget, maxWait 10 s to start a transaction (TD-007) plus Prisma's
  // default 5 s transaction timeout, before the app answers with an error. Waits on local state set their own.
  expect: { timeout: 15_000 },
  // M5.8: with four workers, the first minute's requests took up to 29 s in the app (P2028, stream errors) over the
  // Wi-Fi; with two, none took 5 s and the run was as long. The product projects keep one worker each.
  workers: 2,
  // M3 plan D5, D24: the product specs create visible products, while the storefront specs expect exactly the seed.
  // So they run in their own projects, which start only after both existing projects have finished. One worker per
  // product project (M3.4): four product specs at once load the dev server enough to slow admin actions and logins.
  projects: [
    { name: "mobile-360", testIgnore: PRODUCT_SPECS, use: mobile },
    { name: "desktop", testIgnore: PRODUCT_SPECS, use: desktop },
    { name: "products-360", testMatch: PRODUCT_SPECS, dependencies: ["mobile-360", "desktop"], workers: 1, use: mobile },
    { name: "products-desktop", testMatch: PRODUCT_SPECS, dependencies: ["mobile-360", "desktop"], workers: 1, use: desktop },
  ],
  // No local server when testing a deployed URL.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: "npm run dev",
        // Poll a static route, so an error on the page under test fails its test instead of the startup.
        url: `${baseURL}/icon.png`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
