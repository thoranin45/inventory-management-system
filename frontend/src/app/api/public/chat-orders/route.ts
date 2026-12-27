import { forwardPublic, refuse } from "@/lib/api/public-forward";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A program such as n8n hands in orders customers wrote in a chat here, with an
 * API key (`Authorization: Bearer ims_...`) made on the Integrations page.
 * FastAPI checks the key; FastAPI itself is never published, so this is the
 * only way in. No session: a signed-in browser's cookie is not used.
 */
export async function POST(req: Request) {
  const key = req.headers.get("authorization");
  if (!key) return refuse(401, "Send the API key as Authorization: Bearer ims_...");
  return forwardPublic("/public/chat-orders", req, { authorization: key });
}
