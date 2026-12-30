import { forwardVerification, forwardWebhook } from "@/lib/api/webhook-forward";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Meta's servers call this address for the shop's Facebook Page (the "Callback URL" of the app's webhook). */
export const POST = (req: Request) => forwardWebhook(req, "/messenger/webhook", "x-hub-signature-256");

/** Once, when the address is set there. */
export const GET = (req: Request) => forwardVerification(req, "/messenger/webhook");
