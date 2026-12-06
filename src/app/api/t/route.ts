import { unstable_cache } from "next/cache";
import { db } from "@/lib/db";
import { activeProductIds, recordEvent } from "@/lib/tracking";

// D3: every admin mutation already revalidates the `products` tag; the hour is the fallback.
const knownIds = unstable_cache(() => activeProductIds(db), ["active-product-ids"], { tags: ["products"], revalidate: 3600 });

// System Design §4.6, M4 plan §4.3 (D1). Public: in the gate test's PUBLIC_ROUTES (D4). Always 204, whatever happened.
export async function POST(request: Request) {
  const text = await request.text().catch(() => "");
  await recordEvent(db, { text, headers: request.headers, now: new Date(), secret: process.env.TRACKING_SECRET, knownIds });
  return new Response(null, { status: 204 });
}
