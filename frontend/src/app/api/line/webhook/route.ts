import { rawRequest } from "@/lib/api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** LINE sends small JSON bodies; anything bigger is not LINE. Same cap as the API. */
const MAX_BODY_BYTES = 256 * 1024;

/**
 * I2: LINE's servers call this address (the "Webhook URL" in LINE
 * Developers). The body is passed to FastAPI byte for byte, because
 * `X-Line-Signature` is an HMAC of exactly those bytes; FastAPI checks it
 * with the channel secret. No session: LINE never has one. FastAPI itself is
 * never published, so this is the only way in.
 */
export async function POST(req: Request) {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.byteLength > MAX_BODY_BYTES) return new Response(null, { status: 413 });

  const signature = req.headers.get("x-line-signature");
  let upstream: Response;
  try {
    upstream = await rawRequest("/line/webhook", {
      method: "POST",
      body,
      contentType: "application/json",
      auth: false,
      headers: signature ? { "x-line-signature": signature } : {},
    });
  } catch {
    return Response.json({ success: false, message: "Service unavailable" }, { status: 502 });
  }
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    },
  });
}
