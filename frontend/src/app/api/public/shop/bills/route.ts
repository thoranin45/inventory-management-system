import { forwardPublic } from "@/lib/api/public-forward";
import { shopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the LINE account that signed in on this browser has to pay. */
export const GET = async () => forwardPublic("/public/shop-bills", undefined, await shopSession());
