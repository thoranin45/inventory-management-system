import { z } from "zod";

import { apiEnvelope } from "./common";

/** What a customer is told about their order in LINE or Messenger (Admin). Mirrors app/services/line_order_service.py. */

export type NewsKind = "total" | "shipped";

const sentSchema = z.object({
  id: z.number(),
  text: z.string(),
  status: z.string(),
  last_error: z.string().nullish(),
  created_at: z.string(),
  sent_at: z.string().nullish(),
});
const reach = {
  channel: z.enum(["LINE", "FACEBOOK"]).nullish(),
  /** LINKED: the customer can be written to. LATE: Messenger takes nothing more, 24 hours after they last wrote */
  recipient: z.enum(["NONE", "LINKED", "BLOCKED", "LATE"]),
  /** Messenger: the end of those 24 hours, passed or not */
  until: z.string().nullish(),
  /** live, simulate (test systems) or off */
  mode: z.string(),
  /** this server can send there */
  ready: z.boolean(),
};

const orderNewsSchema = z.object({
  kind: z.enum(["total", "shipped"]),
  /** what would be sent now; null while there is nothing to tell */
  text: z.string().nullable(),
  /** under the text, in Messenger */
  buttons: z.array(z.string()).nullish(),
  /** newest first */
  sent: z.array(sentSchema),
  /** the customer has this very text */
  told: z.boolean(),
});
export type OrderNews = z.infer<typeof orderNewsSchema>;

/** `chat_order_id` null: the order did not come from a chat. */
export const lineNewsEnvelope = apiEnvelope(
  z.object({ ...reach, chat_order_id: z.number().nullable(), url: z.string().nullable(), news: z.array(orderNewsSchema) }),
);
export type LineNews = z.infer<typeof lineNewsEnvelope>["data"];

export const shortNewsEnvelope = apiEnvelope(z.object({ ...reach, sent: z.array(sentSchema) }));
export type ShortNews = z.infer<typeof shortNewsEnvelope>["data"];

/** `position`: which line of the chat order. `left`: how many there are, 0 for none, left out when only "not enough" is known. */
export interface ShortLine {
  position: number;
  left?: string;
}
