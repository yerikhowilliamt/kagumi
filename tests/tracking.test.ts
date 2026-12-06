// Visitor hash and request headers (milestone plan D3, System Design §4.6 step 3), written from the plan.
import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isBot, loginRateKey, requestVisitor, visitorHash } from "@/lib/tracking";
import { parseTrackEvent } from "@/lib/validation";

const SECRET = "test-secret-not-a-real-value";
const IP = "203.0.113.7";
const UA = "Mozilla/5.0 (Linux; Android 14) kagumi-test";
const at = (iso: string) => new Date(iso);

describe("visitorHash (D3)", () => {
  it("is SHA-256(ip + ua + HMAC-SHA256(secret, WIB date)) as 64 hex characters", () => {
    const now = at("2026-11-20T03:00:00Z"); // 10:00 WIB, 2026-11-20
    const salt = createHmac("sha256", SECRET).update("2026-11-20").digest("hex");
    const expected = createHash("sha256").update(IP + UA + salt).digest("hex");
    const hash = visitorHash({ ip: IP, ua: UA, now, secret: SECRET });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(expected);
  });

  it("is equal across one WIB day and changes at 17:00 UTC (00:00 WIB)", () => {
    const hash = (iso: string) => visitorHash({ ip: IP, ua: UA, now: at(iso), secret: SECRET });
    expect(hash("2026-11-19T17:00:00Z")).toBe(hash("2026-11-20T16:59:59.999Z"));
    expect(hash("2026-11-20T16:59:59.999Z")).not.toBe(hash("2026-11-20T17:00:00Z"));
    expect(hash("2026-11-19T16:59:59.999Z")).not.toBe(hash("2026-11-19T17:00:00Z"));
  });

  it("changes with the IP, the user agent and the secret", () => {
    const now = at("2026-11-20T03:00:00Z");
    const base = visitorHash({ ip: IP, ua: UA, now, secret: SECRET });
    expect(visitorHash({ ip: "203.0.113.8", ua: UA, now, secret: SECRET })).not.toBe(base);
    expect(visitorHash({ ip: IP, ua: `${UA} x`, now, secret: SECRET })).not.toBe(base);
    expect(visitorHash({ ip: IP, ua: UA, now, secret: `${SECRET}x` })).not.toBe(base);
  });

  it("never contains the IP, neither in the hash nor in the rate-limit key", () => {
    for (const ip of [IP, "2001:db8::1", "1234"]) {
      const hash = visitorHash({ ip, ua: UA, now: at("2026-11-20T03:00:00Z"), secret: SECRET });
      expect(hash).not.toContain(ip);
      expect(`checkout:${hash}`).not.toContain(ip);
      expect(`checkout:${hash}`.length).toBe(73);
    }
  });

  it("loginRateKey (SEC-M5-01) is login: + the hash of the IP alone: the user agent doesn't change it, the IP does", () => {
    const now = at("2026-11-20T03:00:00Z");
    const req = (ip: string, ua: string) => new Headers({ "x-forwarded-for": ip, "user-agent": ua });
    const base = loginRateKey(req(IP, UA), now, SECRET);
    expect(base).toBe(`login:${visitorHash({ ip: IP, ua: "", now, secret: SECRET })}`);
    expect(loginRateKey(req(IP, `${UA} x`), now, SECRET)).toBe(base);
    expect(loginRateKey(req("203.0.113.8", UA), now, SECRET)).not.toBe(base);
    expect(base).not.toContain(IP);
    expect(() => loginRateKey(req(IP, UA), now, undefined)).toThrow();
  });

  it("throws when the secret is missing or empty (no silent skip of the rate limit)", () => {
    const now = at("2026-11-20T03:00:00Z");
    expect(() => visitorHash({ ip: IP, ua: UA, now, secret: undefined })).toThrow();
    expect(() => visitorHash({ ip: IP, ua: UA, now, secret: "" })).toThrow();
  });
});

describe("requestVisitor (D3)", () => {
  it("takes the first x-forwarded-for entry, trimmed", () => {
    const headers = new Headers({ "x-forwarded-for": " 203.0.113.7 , 10.0.0.1", "x-real-ip": "198.51.100.1", "user-agent": UA });
    expect(requestVisitor(headers)).toEqual({ ip: IP, ua: UA });
  });

  it("falls back to x-real-ip, then to empty strings", () => {
    expect(requestVisitor(new Headers({ "x-real-ip": " 198.51.100.1 " }))).toEqual({ ip: "198.51.100.1", ua: "" });
    expect(requestVisitor(new Headers({ "x-forwarded-for": "", "x-real-ip": "198.51.100.1" }))).toEqual({ ip: "198.51.100.1", ua: "" });
    expect(requestVisitor(new Headers())).toEqual({ ip: "", ua: "" });
  });
});

// M4.1, written from the M4 plan §4.3 (D1) and System Design §4.6 step 1–2.
describe("isBot (D1 step 1)", () => {
  it("drops an empty user agent and every listed word, in any case", () => {
    for (const ua of ["", "Googlebot/2.1", "Mozilla/5.0 (compatible; bingbot/2.0)", "AhrefsCrawler", "Baiduspider", "Slack link preview", "x Chrome-Lighthouse", "Mozilla/5.0 HeadlessChrome/120", "kagumi-e2e-headless"]) {
      expect(isBot(ua), ua).toBe(true);
    }
  });

  it("keeps ordinary browsers, the Lighthouse default mobile user agent included (X5)", () => {
    for (const ua of [
      UA,
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.8154.6 Safari/537.36 kagumi-e2e/t-1",
      "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36",
    ]) {
      expect(isBot(ua), ua).toBe(false);
    }
  });
});

describe("parseTrackEvent (D1 step 2)", () => {
  const ID = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

  it("accepts the three client types and maps them to the stored enum", () => {
    expect(parseTrackEvent('{"type":"page_view"}')).toEqual({ type: "PAGE_VIEW", productId: null });
    expect(parseTrackEvent(`{"type":"product_view","productId":"${ID}"}`)).toEqual({ type: "PRODUCT_VIEW", productId: ID });
    expect(parseTrackEvent(`{"type":"add_to_cart","productId":"${ID.toUpperCase()}"}`)).toEqual({ type: "ADD_TO_CART", productId: ID });
  });

  it("refuses checkout, other types, a wrong case, extra keys, a missing or forbidden productId", () => {
    for (const body of [
      '{"type":"checkout"}',
      `{"type":"checkout","productId":"${ID}"}`,
      '{"type":"PAGE_VIEW"}',
      '{"type":"purchase"}',
      '{"type":"page_view","x":1}',
      `{"type":"page_view","productId":"${ID}"}`,
      `{"type":"product_view","productId":"${ID}","qty":2}`,
      '{"type":"product_view"}',
      '{"type":"add_to_cart","productId":"not-a-uuid"}',
      "{}",
      "[]",
      "null",
      '"page_view"',
    ]) {
      expect(parseTrackEvent(body), body).toBeNull();
    }
  });

  it("refuses invalid JSON and a body over 1 KB", () => {
    expect(parseTrackEvent("")).toBeNull();
    expect(parseTrackEvent("{type:page_view}")).toBeNull();
    const padded = (n: number) => `{"type":"page_view"${" ".repeat(n - 20)}}`;
    expect(padded(1024)).toHaveLength(1024);
    expect(parseTrackEvent(padded(1024))).toEqual({ type: "PAGE_VIEW", productId: null });
    expect(parseTrackEvent(padded(1025))).toBeNull();
  });
});
