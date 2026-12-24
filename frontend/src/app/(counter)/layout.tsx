import { redirect } from "next/navigation";

import { SessionProvider } from "@/components/session-provider";
import { getSessionUser } from "@/lib/api/auth";
import { isAdmin, isCashier } from "@/lib/auth/permissions";

export const dynamic = "force-dynamic";

/** The counter: the whole window, without the sidebar. For cashiers it is the only page there is. */
export default async function CounterLayout({ children }: LayoutProps<"/">) {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/counter");
  if (user.must_change_password) redirect("/change-password");
  if (!isCashier(user.role) && !isAdmin(user.role)) redirect("/dashboard");
  return <SessionProvider user={user}>{children}</SessionProvider>;
}
