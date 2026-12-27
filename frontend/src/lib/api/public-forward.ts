import "server-only";

import { rawRequest } from "./server";

/** The longest JSON FastAPI takes on a public address is well below this. */
const MAX_JSON_BYTES = 64 * 1024;
/** One file of 10 MB, the most FastAPI keeps, and the fields around it. */
const MAX_FORM_BYTES = 11 * 1024 * 1024;

export const refuse = (status: number, message: string) =>
  Response.json({ success: false, message }, { status, headers: { "cache-control": "no-store" } });

/**
 * Pass a call from outside (no sign-in) on to FastAPI, which is never published itself, and
 * its answer back. A signed-in browser's session is never used here. `form`: the call brings a file.
 */
export async function forwardPublic(path: string, req?: Request, headers?: Record<string, string>, { form = false } = {}): Promise<Response> {
  let body: Uint8Array<ArrayBuffer> | undefined;
  let contentType = "application/json";
  if (req) {
    const most = form ? MAX_FORM_BYTES : MAX_JSON_BYTES;
    if (form) contentType = req.headers.get("content-type") ?? ""; // holds the boundary between the fields
    if (form && !contentType.toLowerCase().startsWith("multipart/form-data")) return refuse(415, "Send the file as a form");
    if (Number(req.headers.get("content-length") ?? "0") > most) return refuse(413, "Too long");
    body = new Uint8Array(await req.arrayBuffer());
    if (body.byteLength > most) return refuse(413, "Too long");
  }

  let upstream: Response;
  try {
    upstream = await rawRequest(path, { auth: false, headers, ...(body ? { method: "POST", body, contentType } : {}) });
  } catch {
    return refuse(502, "Service unavailable");
  }
  const retryAfter = upstream.headers.get("retry-after");
  const fileName = upstream.headers.get("content-disposition");
  return new Response(await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
      ...(retryAfter ? { "retry-after": retryAfter } : {}),
      ...(fileName ? { "content-disposition": fileName } : {}),
    },
  });
}
