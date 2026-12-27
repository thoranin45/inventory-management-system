import { forwardPublic } from "@/lib/api/public-forward";
import { shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The orders of the LINE account that signed in on this browser. */
export const GET = async () => forwardPublic("/public/shop-orders", undefined, await shopSession());
