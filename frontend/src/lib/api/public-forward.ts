import "server-only";

import { rawRequest } from "./server";

/** The longest body FastAPI takes on a public address is well below this. */
const MAX_BODY_BYTES = 64 * 1024;

export const refuse = (status: number, message: string) =>
  Response.json({ success: false, message }, { status, headers: { "cache-control": "no-store" } });

/**
 * Pass a call from outside (no sign-in) on to FastAPI, which is never published itself, and
 * its answer back. A signed-in browser's session is never used here.
 */
export async function forwardPublic(path: string, req?: Request, headers?: Record<string, string>): Promise<Response> {
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (req) {
    if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return refuse(413, "Too long");
    body = new Uint8Array(await req.arrayBuffer());
    if (body.byteLength > MAX_BODY_BYTES) return refuse(413, "Too long");
  }

  let upstream: Response;
  try {
    upstream = await rawRequest(path, { auth: false, headers, ...(body ? { method: "POST", body, contentType: "application/json" } : {}) });
  } catch {
    return refuse(502, "Service unavailable");
  }
  const retryAfter = upstream.headers.get("retry-after");
  return new Response(await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
      ...(retryAfter ? { "retry-after": retryAfter } : {}),
    },
  });
}
