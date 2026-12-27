import { forwardPublic, refuse } from "@/lib/api/public-forward";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Where one order is, for whoever has its link. */
export async function GET(_req: Request, ctx: RouteContext<"/api/public/shop/orders/[token]">) {
  const { token } = await ctx.params;
  if (!/^[\w-]{1,60}$/.test(token)) return refuse(404, "Order not found");
  return forwardPublic(`/public/shop-orders/${token}`);
}
