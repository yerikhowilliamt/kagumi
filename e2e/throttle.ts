// M5 plan D13 (TD-008): E2E_CPU_RATE=<n> slows the CPU of every page n× through a CDP session, which opens the window
// between a server-rendered control showing and React attaching its handlers (ERR-006). Unset: no effect at all.
// Every spec imports from this file instead of @playwright/test, so the switch reaches all of them.
import { test as base, type BrowserContext } from "@playwright/test";

export * from "@playwright/test";

const raw = process.env.E2E_CPU_RATE;
const rate = raw === undefined ? undefined : Number(raw);
if (rate !== undefined && !(rate >= 1)) throw new Error("E2E_CPU_RATE must be a number of at least 1");

const throttled = new WeakSet<BrowserContext>();

// Wraps newPage rather than listening for the "page" event: the rate is set before the caller's first goto.
function throttle(context: BrowserContext, cpuRate: number) {
  if (throttled.has(context)) return;
  throttled.add(context);
  const newPage = context.newPage.bind(context);
  context.newPage = async () => {
    const page = await newPage();
    await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
    return page;
  };
}

export const test = base.extend<object, { cpuThrottle: void }>({
  // Worker scope: the product specs open their own contexts with browser.newContext(), some in beforeAll.
  cpuThrottle: [
    async ({ browser }, provide) => {
      if (rate !== undefined) {
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async (options) => {
          const context = await newContext(options);
          throttle(context, rate);
          return context;
        };
      }
      await provide();
    },
    { scope: "worker", auto: true },
  ],
  context: async ({ context }, provide) => {
    if (rate !== undefined) throttle(context, rate);
    await provide(context);
  },
});
