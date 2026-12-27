import { forwardPublic, refuse } from "@/lib/api/public-forward";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The small picture of a product on the order page. FastAPI refuses any other product. */
export async function GET(_req: Request, ctx: RouteContext<"/api/public/shop/images/[id]">) {
  const { id } = await ctx.params;
  if (!/^\d{1,9}$/.test(id)) return refuse(404, "Product not found");
  const res = await forwardPublic(`/shop/images/${id}`);
  if (res.ok) res.headers.set("cache-control", "public, max-age=3600");
  return res;
}
