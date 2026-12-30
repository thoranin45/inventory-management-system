import { z } from "zod";

import type { Tone } from "@/lib/status";
import type { AddressPartsValue } from "@/lib/thai-address";
import { apiEnvelope, decimalString, paginated } from "./common";
import { customerRowSchema } from "./sales";

/** Orders customers wrote in a chat (Admin only). Mirrors app/services/chat_order_service.py. */

export const CHAT_ORDER_STATUSES = ["NEW", "ORDERED", "DISMISSED"] as const;
export type ChatOrderStatus = (typeof CHAT_ORDER_STATUSES)[number];
export const CHAT_ORDER_TONE: Record<ChatOrderStatus, Tone> = { NEW: "warning", ORDERED: "success", DISMISSED: "neutral" };

export const chatOrderSchema = z.object({
  id: z.number(),
  channel: z.enum(["LINE", "FACEBOOK", "OTHER"]),
  /** the name of the key it came in with */
  source: z.string(),
  sender_name: z.string().nullish(),
  /** what they call themselves in LINE, when they signed in on the order page */
  line_name: z.string().nullish(),
  /** what Facebook calls them, when Meta tells it */
  messenger_name: z.string().nullish(),
  phone: z.string().nullish(),
  address: z.string().nullish(),
  note: z.string().nullish(),
  message: z.string().nullish(),
  lines: z.array(z.object({ text: z.string(), quantity: z.string().nullish(), unit: z.string().nullish() })),
  status: z.enum(CHAT_ORDER_STATUSES),
  received_at: z.string(),
  handled_at: z.string().nullish(),
  handled_by: z.string().nullish(),
  sales_order_id: z.number().nullish(),
  so_number: z.string().nullish(),
  sales_order_status: z.string().nullish(),
});
export type ChatOrder = z.infer<typeof chatOrderSchema>;

/** One line as the system understood it. What fits no single product, or no unit of it, is null. */
const guessSchema = z.object({
  written: z.string(),
  product_id: z.number().nullable(),
  product_name: z.string().nullish(),
  sku: z.string().nullish(),
  unit_id: z.number().nullable(),
  unit_factor: decimalString,
  /** in the chosen unit */
  quantity: z.string().nullable(),
  unit_price: decimalString.nullable(),
});

export const chatOrderDetailSchema = chatOrderSchema.extend({
  /** it came from a LINE account that can be linked to its customer */
  line_account: z.boolean().nullish(),
  /** the same of a Facebook account */
  messenger_account: z.boolean().nullish(),
  customer: customerRowSchema.extend({ why: z.enum(["LINE", "FACEBOOK", "BEFORE", "PHONE"]) }).nullable(),
  guesses: z.array(guessSchema),
});
/** With the address in the fields of the form, as far as it could be read (useChatOrder). */
export type ChatOrderDetail = z.infer<typeof chatOrderDetailSchema> & { address_parts: AddressPartsValue | null };

export const chatOrderPageEnvelope = apiEnvelope(paginated(chatOrderSchema));
export const chatOrderDetailEnvelope = apiEnvelope(chatOrderDetailSchema);
export const chatOrderStatusEnvelope = apiEnvelope(z.object({ id: z.number(), status: z.string() }));

/** The app a chat order came in, by its name there. */
export const chatApp = (channel: string | null | undefined) => (channel === "FACEBOOK" ? "Messenger" : "LINE");
/** Whose account it is. */
export const accountApp = (channel: string | null | undefined) => (channel === "FACEBOOK" ? "Facebook" : "LINE");

/** What the customer wrote, in one text: their message, or the lines when only those came. */
export function chatText(chat: ChatOrder): string {
  return chat.message || chat.lines.map((l) => [l.text, l.quantity, l.unit].filter(Boolean).join(" ")).join("\n");
}
