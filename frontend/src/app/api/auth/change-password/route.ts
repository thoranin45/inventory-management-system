import { NextResponse } from "next/server";

import { changePassword } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { changePasswordInputSchema } from "@/lib/api/schemas/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Go-live G2: change your own password. Browser -> here -> FastAPI
 * /auth/change-password with the session cookie's token. FastAPI ends the
 * user's other sessions and returns a new token, which replaces the cookie
 * (see `changePassword`); only the user profile goes back to the browser.
 * A wrong current password stays a 400, so the client does not read it as an
 * expired session.
 */
export async function POST(req: Request) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request body." }, { status: 400 });
  }

  const parsed = changePasswordInputSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        message: "Some of the submitted values are not valid.",
        errors: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
      },
      { status: 422 },
    );
  }

  try {
    const user = await changePassword(parsed.data);
    return NextResponse.json({ success: true, data: { user } });
  } catch (e) {
    if (e instanceof ApiError) {
      const status = e.status && e.status >= 400 ? e.status : 502;
      return NextResponse.json(
        { success: false, message: e.userMessage, request_id: e.requestId, errors: e.details },
        { status },
      );
    }
    return NextResponse.json({ success: false, message: "Could not change the password." }, { status: 502 });
  }
}
