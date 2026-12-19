import { NextResponse, type NextRequest } from "next/server";

import { CROSS_ORIGIN_MESSAGE, isCrossOriginRequest } from "@/lib/api/cross-origin";

/**
 * Runs before the app's own `/api/*` routes (BFF, auth, preferences) and
 * refuses state-changing requests that a browser marks as coming from another
 * site. See `lib/api/cross-origin.ts` for the rule.
 */
export function proxy(request: NextRequest) {
  if (isCrossOriginRequest(request.method, request.headers)) {
    return NextResponse.json(
      { success: false, message: CROSS_ORIGIN_MESSAGE },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/api/:path*",
};
