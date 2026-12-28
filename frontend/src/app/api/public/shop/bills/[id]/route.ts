import { forwardPublic, refuse } from "@/lib/api/public-forward";
import { shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The PDF of a bill. FastAPI gives it only to the LINE account linked to its customer. */
export async function GET(_req: Request, ctx: RouteContext<"/api/public/shop/bills/[id]">) {
  const { id } = await ctx.params;
  if (!/^\d{1,9}$/.test(id)) return refuse(404, "Bill not found");
  return forwardPublic(`/public/shop-bills/${id}/pdf`, undefined, await shopSession());
}
