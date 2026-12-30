import "server-only";

import { cookies } from "next/headers";

import { serverConfig } from "@/lib/config";

/**
 * Which LINE or Facebook account opened the order page: a text FastAPI signed (line_login_service,
 * messenger_service), kept where the page's own code can't read it. It opens that account's orders and nothing else, and is no sign-in to IMS.
 */
const SESSION = "ims_shop_line";
/** Between leaving for LINE and coming back: `{where to return}:{state}`. */
const LEAVING = "ims_shop_line_state";
const LEAVING_SECONDS = 600;
const VIEWS = ["cart", "again", "bills"];

const kept = { httpOnly: true, secure: serverConfig.cookieSecure, sameSite: "lax", path: "/" } as const;
const isView = (view: string | null | undefined): view is string => !!view && VIEWS.includes(view);
export const backTo = (view: string | null | undefined) => (isView(view) ? `/shop?view=${view}` : "/shop");

/** A `Location` without a host: behind nginx this app doesn't know the public one. */
export const goTo = (location: string) => new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

/** The header FastAPI reads the account from; none for a visitor who has not signed in. */
export async function shopSession(): Promise<Record<string, string>> {
  const value = (await cookies()).get(SESSION)?.value ?? "";
  return /^[\w.-]{1,300}$/.test(value) ? { "x-shop-session": value } : {};
}

export async function keepShopSession(session: string, seconds: number) {
  (await cookies()).set(SESSION, session, { ...kept, maxAge: seconds });
}

export async function endShopSession() {
  (await cookies()).delete(SESSION);
}

export async function leaveForLine(state: string, view: string | null) {
  (await cookies()).set(LEAVING, `${isView(view) ? view : ""}:${state}`, { ...kept, maxAge: LEAVING_SECONDS });
}

/** What this browser left with, once: the state it must come back with, and the page it was on. */
export async function backFromLine(): Promise<{ state: string | null; page: string }> {
  const jar = await cookies();
  const [view, state] = (jar.get(LEAVING)?.value ?? "").split(":");
  jar.delete(LEAVING);
  return { state: state || null, page: backTo(view) };
}
