import { forwardPublic, refuse } from "@/lib/api/public-forward";
import { shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How much an order (by its link) or bills (`12,15`) come to, and where to pay it. */
export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const [order, bills] = [query.get("order") ?? "", query.get("bills") ?? ""];
  const about = /^[\w-]{1,60}$/.test(order) ? `order=${order}` : /^[\d,]{1,500}$/.test(bills) ? `bills=${bills}` : null;
  if (!about) return refuse(404, "Nothing to pay was found");
  return forwardPublic(`/public/shop-payments?${about}`, undefined, await shopSession());
}

/** "I paid", with the slip. */
export const POST = async (req: Request) => forwardPublic("/public/shop-payments", req, await shopSession(), { form: true });
