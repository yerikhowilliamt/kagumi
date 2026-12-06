// /api/t against the development branch (task M4.1 K2–K5), written from the M4 plan §4.3 (D1, D3) and exit
// criteria 1 and 4. Every test runs in a transaction that is always rolled back, with a fixed `now` (W1): nothing
// persists. The known-product list is read from the test's transaction, as the route reads it through its cache.
// The route itself (TR-M4.1-01) runs with its `db` set to the test's transaction and `unstable_cache` passing its
// function through, so its own wiring of the product list and the database is what stores or drops the row.
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { assertDevelopmentDatabase } from "../../prisma/seed.ts";
import { activeProductIds, recordEvent, TRACK_LIMIT, visitorHash } from "@/lib/tracking";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set: tests/db needs the development branch in .env");
}
assertDevelopmentDatabase();

const state = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("next/cache", () => ({ unstable_cache: <T>(fn: T) => fn }));
vi.mock("@/lib/db", async (importOriginal) => {
  const real = (await importOriginal<typeof import("@/lib/db")>()).db;
  return {
    db: new Proxy(real, {
      get(target, prop) {
        const client = (state.tx ?? target) as typeof real;
        const value = Reflect.get(client, prop);
        return typeof value === "function" ? value.bind(client) : value;
      },
    }),
  };
});

const { db } = await import("@/lib/db");

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];
const ROLLBACK = new Error("rollback");

async function rolledBack(fn: (tx: Tx) => Promise<void>) {
  await expect(
    db.$transaction(
      async (tx) => {
        await fn(tx);
        throw ROLLBACK;
      },
      // maxWait: opening a Neon connection can take longer than Prisma's 2 s default (P2028, ERR-003).
      { maxWait: 10_000, timeout: 30_000 },
    ),
  ).rejects.toBe(ROLLBACK);
}

// A window no other test or real visitor writes to: 2031, at a fixed instant.
const NOW = new Date("2031-03-14T03:00:00Z");
const WINDOW = new Date("2031-03-14T03:00:00Z"); // the 10-minute window NOW falls in
const SECRET = "test-secret-not-a-real-value";
const IP = "203.0.113.7";
const UA = `Mozilla/5.0 (Linux; Android 14) kagumi-test/${randomUUID()}`;
const headers = (ua = UA, ip = IP) => new Headers({ "x-forwarded-for": ip, "user-agent": ua });

async function fixtures(tx: Tx) {
  const [shown, hidden] = await Promise.all([
    tx.product.create({ data: { name: `Test M4.1 ${randomUUID()}`, category: "Test", type: "READY_STOCK" } }),
    tx.product.create({ data: { name: `Test M4.1 ${randomUUID()}`, category: "Test", type: "READY_STOCK", isActive: false } }),
  ]);
  return { shown: shown.id, hidden: hidden.id };
}

const sendWith = (tx: Tx, text: string, h: Headers, secret: string | undefined) =>
  recordEvent(tx, { text, headers: h, now: NOW, secret, knownIds: () => activeProductIds(tx) });
const send = (tx: Tx, text: string, h = headers()) => sendWith(tx, text, h, SECRET);

const mine = (tx: Tx, ua = UA) => tx.event.findMany({ where: { visitorHash: visitorHash({ ip: IP, ua, now: NOW, secret: SECRET }) } });
const eventsAt = (tx: Tx) => tx.event.count({ where: { createdAt: NOW } });

describe("recordEvent (D1)", () => {
  it("records one row per client type with its type, product and time (K2)", async () => {
    await rolledBack(async (tx) => {
      const { shown } = await fixtures(tx);
      expect(await send(tx, '{"type":"page_view"}')).toBe("recorded");
      expect(await send(tx, JSON.stringify({ type: "product_view", productId: shown }))).toBe("recorded");
      expect(await send(tx, JSON.stringify({ type: "add_to_cart", productId: shown.toUpperCase() }))).toBe("recorded");
      const rows = await mine(tx);
      expect(rows.map(({ type, productId, createdAt }) => ({ type, productId, createdAt }))).toEqual([
        { type: "PAGE_VIEW", productId: null, createdAt: NOW },
        { type: "PRODUCT_VIEW", productId: shown, createdAt: NOW },
        { type: "ADD_TO_CART", productId: shown, createdAt: NOW },
      ]);
    });
  });

  it("inserts nothing for a checkout, a bot or empty user agent, an unknown or hidden product, a bad body (K2)", async () => {
    await rolledBack(async (tx) => {
      const { shown, hidden } = await fixtures(tx);
      const cases: [string, Headers, string][] = [
        ['{"type":"checkout"}', headers(), "invalid"],
        [JSON.stringify({ type: "checkout", productId: shown }), headers(), "invalid"],
        ['{"type":"page_view"}', headers("Googlebot/2.1"), "bot"],
        ['{"type":"page_view"}', headers(`${UA} Chrome-Lighthouse`), "bot"],
        ['{"type":"page_view"}', headers(`${UA} HeadlessChrome`), "bot"],
        ['{"type":"page_view"}', new Headers({ "x-forwarded-for": IP }), "bot"],
        [JSON.stringify({ type: "product_view", productId: randomUUID() }), headers(), "unknown_product"],
        [JSON.stringify({ type: "add_to_cart", productId: hidden }), headers(), "unknown_product"],
        [JSON.stringify({ type: "page_view", productId: shown }), headers(), "invalid"],
        ['{"type":"page_view","extra":true}', headers(), "invalid"],
        [`{"type":"page_view"${" ".repeat(1010)}}`, headers(), "invalid"],
        ["{not json", headers(), "invalid"],
        ["", headers(), "invalid"],
      ];
      for (const [text, h, outcome] of cases) expect(await send(tx, text, h), text.slice(0, 60)).toBe(outcome);
      expect(await eventsAt(tx)).toBe(0);
      // Dropped before the rate limit: no hit counted either.
      expect(await tx.rateLimit.count({ where: { key: { startsWith: "track:" }, windowStart: WINDOW } })).toBe(0);
    });
  });

  it("stores the 60th event of a visitor in one window, drops the 61st, and still stores another visitor (K3)", async () => {
    await rolledBack(async (tx) => {
      expect(TRACK_LIMIT).toBe(60);
      const key = `track:${visitorHash({ ip: IP, ua: UA, now: NOW, secret: SECRET })}`;
      await tx.rateLimit.create({ data: { key, windowStart: WINDOW, count: 58 } });
      expect(await send(tx, '{"type":"page_view"}')).toBe("recorded"); // 59th
      expect(await send(tx, '{"type":"page_view"}')).toBe("recorded"); // 60th
      expect(await send(tx, '{"type":"page_view"}')).toBe("rate_limited"); // 61st
      expect(await mine(tx)).toHaveLength(2);
      const other = `${UA} other`;
      expect(await send(tx, '{"type":"page_view"}', headers(other))).toBe("recorded");
      expect(await mine(tx, other)).toHaveLength(1);
    });
  });

  it("stores no IP: the visitor hash and the rate-limit key are hex, and neither row contains the IP (K4)", async () => {
    await rolledBack(async (tx) => {
      expect(await send(tx, '{"type":"page_view"}')).toBe("recorded");
      const [event] = await mine(tx);
      expect(event.visitorHash).toMatch(/^[0-9a-f]{64}$/);
      const [limit] = await tx.rateLimit.findMany({ where: { key: `track:${event.visitorHash}`, windowStart: WINDOW } });
      expect(limit.key).toMatch(/^track:[0-9a-f]{64}$/);
      // Every column as the database stores it, not as Prisma maps it.
      const rows = await tx.$queryRaw<{ row: string }[]>`
        SELECT row_to_json(e)::text AS row FROM events e WHERE e.id = ${event.id}
        UNION ALL SELECT row_to_json(r)::text FROM rate_limits r WHERE r.key = ${limit.key}`;
      expect(rows).toHaveLength(2);
      for (const { row } of rows) {
        expect(row).not.toContain(IP);
        expect(row).not.toContain("kagumi-test");
      }
    });
  });

  it("without TRACKING_SECRET logs one line without the body, IP or user agent and records nothing (K5)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await rolledBack(async (tx) => {
        const { shown } = await fixtures(tx);
        const body = JSON.stringify({ type: "product_view", productId: shown });
        expect(await sendWith(tx, body, headers(), undefined)).toBe("error");
        expect(await sendWith(tx, body, headers(), "")).toBe("error");
        expect(await eventsAt(tx)).toBe(0);
        expect(await tx.rateLimit.count({ where: { key: { startsWith: "track:" }, windowStart: WINDOW } })).toBe(0);
      });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[0]).toEqual(["[track] failed", "Error", ""]);
      const logged = JSON.stringify(spy.mock.calls);
      for (const secret of [IP, "kagumi-test", "product_view"]) expect(logged).not.toContain(secret);
    } finally {
      spy.mockRestore();
    }
  });

  it("answers a database error with the outcome error and one log line, without throwing", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failing = {
        $queryRaw: () => Promise.reject(Object.assign(new Error(`boom ${IP}`), { name: "PrismaClientKnownRequestError", code: "P1001" })),
        event: { create: vi.fn() },
      } as unknown as Tx;
      const outcome = await recordEvent(failing, { text: '{"type":"page_view"}', headers: headers(), now: NOW, secret: SECRET, knownIds: async () => [] });
      expect(outcome).toBe("error");
      expect(spy.mock.calls).toEqual([["[track] failed", "PrismaClientKnownRequestError", "P1001"]]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("activeProductIds (D3)", () => {
  it("lists active products, past-deadline ones included, and leaves hidden ones out", async () => {
    await rolledBack(async (tx) => {
      const { shown, hidden } = await fixtures(tx);
      const past = await tx.product.create({
        data: { name: `Test M4.1 ${randomUUID()}`, category: "Test", type: "PRE_ORDER", orderDeadline: new Date("2020-01-01") },
      });
      const ids = await activeProductIds(tx);
      expect(ids).toContain(shown);
      expect(ids).toContain(past.id);
      expect(ids).not.toContain(hidden);
    });
  });
});

describe("POST /api/t (TR-M4.1-01)", () => {
  it("stores a beacon for an active product, drops a hidden one, and answers 204 with no body either way", async () => {
    vi.stubEnv("TRACKING_SECRET", SECRET);
    const { POST } = await import("@/app/api/t/route");
    const post = (body: unknown) =>
      POST(new Request("http://localhost/api/t", { method: "POST", headers: headers(), body: JSON.stringify(body) }));
    try {
      await rolledBack(async (tx) => {
        state.tx = tx;
        const { shown, hidden } = await fixtures(tx);
        for (const body of [
          { type: "product_view", productId: shown },
          { type: "add_to_cart", productId: hidden },
          { type: "add_to_cart", productId: shown },
        ]) {
          const response = await post(body);
          expect(response.status).toBe(204);
          expect(await response.text()).toBe("");
        }
        const rows = await tx.event.findMany({ where: { productId: { in: [shown, hidden] } }, orderBy: { id: "asc" } });
        expect(rows.map(({ type, productId }) => ({ type, productId }))).toEqual([
          { type: "PRODUCT_VIEW", productId: shown },
          { type: "ADD_TO_CART", productId: shown },
        ]);
        expect(rows.every((row) => /^[0-9a-f]{64}$/.test(row.visitorHash))).toBe(true);
      });
    } finally {
      state.tx = null;
      vi.unstubAllEnvs();
    }
  });
});
