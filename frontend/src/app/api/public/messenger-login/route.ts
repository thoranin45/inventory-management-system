import { z } from "zod";

import { forwardPublic } from "@/lib/api/public-forward";
import { backTo, goTo, keepShopSession, shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const openedSchema = z.object({ data: z.object({ session: z.string(), seconds: z.number() }) });

/**
 * A person's own button in the shop's Messenger chat opens this. The key in the address says, signed by
 * FastAPI, whose button it is. When it is too old, whoever this browser knows already goes on as they are.
 */
export async function GET(req: Request) {
  const asked = new URL(req.url).searchParams;
  const body = JSON.stringify({ key: asked.get("key") ?? "" });
  const res = await forwardPublic("/public/messenger-login", new Request(req.url, { method: "POST", body }));
  const opened = openedSchema.safeParse(res.ok ? await res.json() : null);
  if (opened.success) await keepShopSession(opened.data.data.session, opened.data.data.seconds);
  else if (!Object.keys(await shopSession()).length) return goTo("/shop?view=expired");
  return goTo(backTo(asked.get("back")));
}
