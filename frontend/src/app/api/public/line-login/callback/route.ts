import { z } from "zod";

import { forwardPublic } from "@/lib/api/public-forward";
import { backFromLine, goTo, keepShopSession } from "@/lib/api/shop-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const finishSchema = z.object({ data: z.object({ session: z.string(), seconds: z.number() }) });

/**
 * LINE sends the browser here. Only the `state` this very browser left with counts, so nobody can be
 * signed in to another person's account by a link. Whoever said no at LINE simply goes on without it.
 */
export async function GET(req: Request) {
  const answer = new URL(req.url).searchParams;
  const { state, page } = await backFromLine();
  const code = answer.get("code");
  if (state && code && answer.get("state") === state) {
    const body = JSON.stringify({ code, state });
    const res = await forwardPublic("/public/line-login/finish", new Request(req.url, { method: "POST", body }));
    const finish = finishSchema.safeParse(res.ok ? await res.json() : null);
    if (finish.success) await keepShopSession(finish.data.data.session, finish.data.data.seconds);
  }
  return goTo(page);
}
