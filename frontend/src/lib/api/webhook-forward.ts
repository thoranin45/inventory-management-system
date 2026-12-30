import "server-only";

import { rawRequest } from "./server";

/** A chat app sends small JSON bodies; anything bigger is not from one. Same cap as the API. */
const MAX_BODY_BYTES = 256 * 1024;

const answerOf = async (upstream: Response) =>
  new Response(await upstream.text(), {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
    },
  });
const unavailable = () => Response.json({ success: false, message: "Service unavailable" }, { status: 502 });

/**
 * A webhook call of LINE or Meta, passed to FastAPI byte for byte, because the signature is an HMAC of
 * exactly those bytes; FastAPI checks it with the channel's secret. No session: they never have one.
 * FastAPI itself is never published, so this is the only way in.
 */
export async function forwardWebhook(req: Request, path: string, signatureHeader: string): Promise<Response> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.byteLength > MAX_BODY_BYTES) return new Response(null, { status: 413 });

  const signature = req.headers.get(signatureHeader);
  try {
    return await answerOf(
      await rawRequest(path, {
        method: "POST",
        body,
        contentType: "application/json",
        auth: false,
        headers: signature ? { [signatureHeader]: signature } : {},
      }),
    );
  } catch {
    return unavailable();
  }
}

/** The one question Meta asks when the address is typed in there: is it yours? */
export async function forwardVerification(req: Request, path: string): Promise<Response> {
  const asked = new URL(req.url).searchParams;
  const passed = new URLSearchParams();
  for (const name of ["hub.mode", "hub.verify_token", "hub.challenge"]) {
    const value = asked.get(name);
    if (value !== null) passed.set(name, value);
  }
  try {
    return await answerOf(await rawRequest(`${path}?${passed}`, { auth: false }));
  } catch {
    return unavailable();
  }
}
