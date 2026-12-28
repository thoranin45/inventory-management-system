import { forwardPublic } from "@/lib/api/public-forward";
import { shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The code the shop gave a customer, to see their bills. */
export const POST = async (req: Request) => forwardPublic("/public/shop-bills/link", req, await shopSession());
