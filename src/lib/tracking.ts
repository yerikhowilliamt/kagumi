// Visitor hash, rate limits and the /api/t event recorder (ADR-0003, M1 plan D3 and D5, M4 plan §4.3).
// Server only: it uses node:crypto. Raw IPs and user agents are never stored or logged.
import { createHash, createHmac } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { jakartaToday } from "./order";
import { parseTrackEvent } from "./validation";

const WINDOW_MS = 10 * 60_000; // fixed 10-minute windows on UTC boundaries (ERD rate_limits)

/** The client IP and user agent of a request. On Vercel the platform sets x-forwarded-for and x-real-ip. */
export function requestVisitor(headers: Pick<Headers, "get">) {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return {
    ip: forwarded || headers.get("x-real-ip")?.trim() || "",
    ua: headers.get("user-agent") ?? "",
  };
}

/** SHA-256(ip + ua + HMAC-SHA256(secret, WIB date)) as 64 hex characters. Throws without a secret. */
export function visitorHash({ ip, ua, now, secret }: { ip: string; ua: string; now: Date; secret: string | undefined }) {
  if (!secret) throw new Error("TRACKING_SECRET is not set");
  const dailySalt = createHmac("sha256", secret).update(jakartaToday(now)).digest("hex");
  return createHash("sha256").update(ip + ua + dailySalt).digest("hex");
}

/**
 * The login rate-limit key (SEC-M5-01, System Design §4.4): the visitor hash of the IP alone. The user agent is left
 * out because the client chooses it (SEC-M5-02). Throws without a secret.
 */
export function loginRateKey(headers: Pick<Headers, "get">, now: Date, secret: string | undefined) {
  return `login:${visitorHash({ ip: requestVisitor(headers).ip, ua: "", now, secret })}`;
}

/** Takes back one hit of `key` in the current window (a successful login, SEC-M5-01). No row: nothing happens. */
export async function refundRateLimit(tx: Pick<Prisma.TransactionClient, "$executeRaw">, key: string, now: Date) {
  const windowStart = new Date(Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS);
  await tx.$executeRaw`UPDATE rate_limits SET count = count - 1 WHERE key = ${key} AND window_start = ${windowStart} AND count > 0`;
}

/**
 * Counts one hit for `key` in the current window and says whether it is within `limit`.
 * One atomic upsert: a concurrent hit on the same key waits for the row lock, so no update is lost.
 */
export async function hitRateLimit(tx: Pick<Prisma.TransactionClient, "$queryRaw">, key: string, now: Date, limit: number) {
  const windowStart = new Date(Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS);
  const [{ count }] = await tx.$queryRaw<{ count: number }[]>`
    INSERT INTO rate_limits (key, window_start, count) VALUES (${key}, ${windowStart}, 1)
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1
    RETURNING count`;
  return count <= limit;
}

/** Events per visitor per 10-minute window (System Design §9). */
export const TRACK_LIMIT = 60;

/** System Design §4.6 step 1. An empty user agent counts as a bot. */
export const isBot = (ua: string) => !ua || /bot|crawl|spider|preview|lighthouse|headless/i.test(ua);

/** The IDs of active products, past-deadline ones included (M4 plan D3). */
export async function activeProductIds(client: Pick<Prisma.TransactionClient, "product">) {
  return (await client.product.findMany({ where: { isActive: true }, select: { id: true } })).map((p) => p.id);
}

export type TrackOutcome = "recorded" | "bot" | "invalid" | "unknown_product" | "rate_limited" | "error";

/**
 * One beacon, checked in the M4 plan §4.3 order. Never throws: the route answers 204 whatever the outcome, and an
 * error logs one line with its name and code only. The rate-limit hit and the insert are two statements, without a
 * transaction: an event lost after its hit was counted is harmless.
 */
export async function recordEvent(
  client: Pick<Prisma.TransactionClient, "$queryRaw" | "event">,
  input: { text: string; headers: Pick<Headers, "get">; now: Date; secret: string | undefined; knownIds: () => Promise<string[]> },
): Promise<TrackOutcome> {
  try {
    const visitor = requestVisitor(input.headers);
    if (isBot(visitor.ua)) return "bot";
    const event = parseTrackEvent(input.text);
    if (!event) return "invalid";
    if (event.productId && !(await input.knownIds()).includes(event.productId)) return "unknown_product";
    const hash = visitorHash({ ...visitor, now: input.now, secret: input.secret });
    if (!(await hitRateLimit(client, `track:${hash}`, input.now, TRACK_LIMIT))) return "rate_limited";
    await client.event.create({ data: { ...event, visitorHash: hash, createdAt: input.now } });
    return "recorded";
  } catch (error) {
    const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
    console.error("[track] failed", String(name ?? "Error"), String(code ?? ""));
    return "error";
  }
}
