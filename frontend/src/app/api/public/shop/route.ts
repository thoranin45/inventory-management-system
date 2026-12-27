import { forwardPublic } from "@/lib/api/public-forward";
import { shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The order page for customers (/shop): what is on it, and an order sent from it. Signing in with LINE is optional. */
export const GET = () => forwardPublic("/shop");
export const POST = async (req: Request) => forwardPublic("/public/shop-orders", req, await shopSession());
