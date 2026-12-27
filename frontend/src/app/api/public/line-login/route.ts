import { z } from "zod";

import { forwardPublic } from "@/lib/api/public-forward";
import { endShopSession, goTo, leaveForLine } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const startSchema = z.object({ data: z.object({ state: z.string(), url: z.string().startsWith("https://access.line.me/") }) });

/** Leave for LINE to say who is ordering. When that is not possible the order page works without it. */
export async function GET(req: Request) {
  const view = new URL(req.url).searchParams.get("back");
  const answer = await forwardPublic("/public/line-login/start", new Request(req.url, { method: "POST" }));
  const start = startSchema.safeParse(answer.ok ? await answer.json() : null);
  if (!start.success) return goTo("/shop");
  await leaveForLine(start.data.data.state, view === "cart" || view === "again" ? view : null);
  return goTo(start.data.data.url);
}

/** Sign out of the order page. */
export async function DELETE() {
  await endShopSession();
  return Response.json({ success: true, message: "Signed out", data: null }, { headers: { "cache-control": "no-store" } });
}
