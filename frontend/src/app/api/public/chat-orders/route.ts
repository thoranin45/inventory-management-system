import { rawRequest } from "@/lib/api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The longest chat order FastAPI takes is well below this. */
const MAX_BODY_BYTES = 64 * 1024;

const refuse = (status: number, message: string) => Response.json({ success: false, message }, { status, headers: { "cache-control": "no-store" } });

/**
 * A program such as n8n hands in orders customers wrote in a chat here, with an
 * API key (`Authorization: Bearer ims_...`) made on the Integrations page.
 * FastAPI checks the key; FastAPI itself is never published, so this is the
 * only way in. No session: a signed-in browser's cookie is not used.
 */
export async function POST(req: Request) {
  const key = req.headers.get("authorization");
  if (!key) return refuse(401, "Send the API key as Authorization: Bearer ims_...");
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return refuse(413, "Too long");
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.byteLength > MAX_BODY_BYTES) return refuse(413, "Too long");

  let upstream: Response;
  try {
    upstream = await rawRequest("/public/chat-orders", {
      method: "POST",
      body,
      contentType: "application/json",
      auth: false,
      headers: { authorization: key },
    });
  } catch {
    return refuse(502, "Service unavailable");
  }
  const retryAfter = upstream.headers.get("retry-after");
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
      ...(retryAfter ? { "retry-after": retryAfter } : {}),
    },
  });
}
