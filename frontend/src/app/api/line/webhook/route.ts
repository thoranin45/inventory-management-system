import { forwardWebhook } from "@/lib/api/webhook-forward";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** I2: LINE's servers call this address (the "Webhook URL" in LINE Developers). */
export const POST = (req: Request) => forwardWebhook(req, "/line/webhook", "x-line-signature");
