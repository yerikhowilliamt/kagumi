// The checkout input rules, shared by the checkout form and createOrder.
// Client components import this file: it may import only zod and ./order.
import { z } from "zod";
import { MAX_LINES, MAX_QTY } from "./order";

export { MAX_LINES, MAX_QTY };

const NAME_REQUIRED = "Nama wajib diisi.";
const NAME_MAX = "Nama maksimal 80 karakter.";
const PHONE = "Isi nomor WhatsApp yang benar, contoh 0812-3456-7890.";
const FULFILLMENT = "Pilih ambil sendiri atau diantar.";
const ADDRESS_REQUIRED = "Alamat wajib diisi untuk pengantaran.";
const ADDRESS_MAX = "Alamat maksimal 300 karakter.";
const DATE_REQUIRED = "Pilih tanggal pesanan.";
const DATE_PAST = "Tanggal tidak boleh sebelum hari ini.";
const NOTE_MAX = "Catatan maksimal 500 karakter.";
const ITEMS = "Keranjang tidak valid. Muat ulang halaman lalu coba lagi.";

/** What createOrder receives (the contract of the checkout form). */
export type CheckoutInput = {
  customerName: string;
  customerPhone: string;
  fulfillment: "PICKUP" | "DELIVERY";
  address?: string;
  requestedDate: string; // "YYYY-MM-DD"
  note?: string;
  items: { productId: string; quantity: number }[];
};

/**
 * "0812-3456-7890", "+62 812 3456 7890" or "6281234567890" → "6281234567890".
 * Null when it is not an Indonesian mobile number of 10–15 digits (System Design §9).
 */
export function normalizePhone(raw: string): string | null {
  const compact = raw.replace(/[\s\-.()]/g, "");
  const digits = compact.startsWith("+628") ? compact.slice(1) : compact.startsWith("08") ? `62${compact.slice(1)}` : compact;
  return /^628\d{7,12}$/.test(digits) ? digits : null;
}

/** `today` is the caller's date in WIB ("YYYY-MM-DD"): the browser and the server each pass their own. */
export function checkoutSchema(today: string) {
  const shared = {
    customerName: z.string(NAME_REQUIRED).trim().min(1, NAME_REQUIRED).max(80, NAME_MAX),
    customerPhone: z.string(PHONE).transform((raw, ctx) => {
      const phone = normalizePhone(raw);
      if (phone === null) {
        ctx.issues.push({ code: "custom", message: PHONE, input: raw });
        return z.NEVER;
      }
      return phone;
    }),
    // abort: a value that is not a date gets one message, not also the "before today" one.
    requestedDate: z.iso.date({ error: DATE_REQUIRED, abort: true }).refine((date) => date >= today, DATE_PAST),
    note: z
      .string(NOTE_MAX)
      .trim()
      .max(500, NOTE_MAX)
      .optional()
      .transform((note) => note || null),
    items: z
      .array(
        z.object(
          // Lower case: a UUID is case-insensitive, so the repeat check and the product lookup see one spelling.
          { productId: z.uuid(ITEMS).toLowerCase(), quantity: z.number(ITEMS).int(ITEMS).min(1, ITEMS).max(MAX_QTY, ITEMS) },
          ITEMS,
        ),
        ITEMS,
      )
      .min(1, ITEMS)
      .max(MAX_LINES, ITEMS)
      .refine((items) => new Set(items.map((item) => item.productId)).size === items.length, ITEMS),
  };
  return z.discriminatedUnion(
    "fulfillment",
    [
      // Pickup has no address: whatever was sent is dropped with the other unknown keys.
      z.object({ ...shared, fulfillment: z.literal("PICKUP") }).transform((order) => ({ ...order, address: null })),
      z.object({
        ...shared,
        fulfillment: z.literal("DELIVERY"),
        address: z.string(ADDRESS_REQUIRED).trim().min(1, ADDRESS_REQUIRED).max(300, ADDRESS_MAX),
      }),
    ],
    FULFILLMENT,
  );
}

/** A valid checkout in the form the order is stored in. */
export type CheckoutData = z.output<ReturnType<typeof checkoutSchema>>;

// The admin product form (M3 plan D12, D18 drafts). Parsed on the server only; the form shows the server's messages.
export const PRODUCT_MESSAGES = {
  name: "Isi nama produk (maks. 80 karakter).",
  category: "Isi kategori (maks. 40 karakter).",
  description: "Deskripsi maks. 500 karakter.",
  price: "Isi angka tanpa koma, misalnya 35.000.",
  orderDeadline: "Tanggal tidak valid.",
  sortOrder: "Isi angka 0–9999.",
} as const;
const M = PRODUCT_MESSAGES;

/** "35.000" → 35000; "" → null (Harga via WA). Dots and spaces are thousands separators; anything else is refused. */
function parsePrice(raw: string, ctx: z.RefinementCtx) {
  if (raw.trim() === "") return null;
  const digits = raw.replace(/[.\s]/g, "");
  const price = /^\d+$/.test(digits) ? Number(digits) : NaN;
  if (price >= 1 && price <= 100_000_000) return price;
  ctx.issues.push({ code: "custom", message: M.price, input: raw });
  return z.NEVER;
}

/** The fields of `FormData` (`Object.fromEntries(form)`) as the product row stores them. */
export const productInput = z.object({
  name: z.string(M.name).trim().min(1, M.name).max(80, M.name),
  category: z.string(M.category).trim().min(1, M.category).max(40, M.category),
  description: z.string(M.description).trim().max(500, M.description),
  price: z.string(M.price).transform(parsePrice),
  type: z.enum(["PRE_ORDER", "READY_STOCK"]),
  // A past date is allowed: it closes the pre-order at once (PRD §5).
  orderDeadline: z
    .string(M.orderDeadline)
    .trim()
    .refine((date) => date === "" || z.iso.date().safeParse(date).success, M.orderDeadline)
    .transform((date) => date || null),
  isActive: z.enum(["true", "false"]).transform((value) => value === "true"),
  sortOrder: z.string(M.sortOrder).trim().regex(/^\d{1,4}$/, M.sortOrder).transform(Number),
});

export type ProductData = z.output<typeof productInput>;
export type ProductField = keyof ProductData;

// The /api/t body (M4 plan §4.3, D1). Strict: an extra key, or a productId on page_view, refuses the event.
// `checkout` is not a client type: only createOrder records it (FR31).
const productId = z.uuid().toLowerCase();
const trackBody = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("page_view") }),
  z.strictObject({ type: z.literal("product_view"), productId }),
  z.strictObject({ type: z.literal("add_to_cart"), productId }),
]);
const TRACK_MAX_BYTES = 1024;

/** The event a beacon body describes, as the `events` row stores it; null for anything else. */
export function parseTrackEvent(text: string) {
  if (new TextEncoder().encode(text).length > TRACK_MAX_BYTES) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const body = trackBody.safeParse(json);
  if (!body.success) return null;
  const { type } = body.data;
  return {
    type: type.toUpperCase() as "PAGE_VIEW" | "PRODUCT_VIEW" | "ADD_TO_CART",
    productId: "productId" in body.data ? body.data.productId : null,
  };
}
