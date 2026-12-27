import { forwardPublic } from "@/lib/api/public-forward";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The order page for customers (/shop): what is on it, and an order sent from it. No sign-in. */
export const GET = () => forwardPublic("/shop");
export const POST = (req: Request) => forwardPublic("/public/shop-orders", req);
