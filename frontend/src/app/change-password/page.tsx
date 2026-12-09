import { redirect } from "next/navigation";

import { BrandMark } from "@/components/shell/brand-mark";
import { LanguageSwitch } from "@/components/shell/language-switch";
import { getSessionUser } from "@/lib/api/auth";
import { pageMetadata } from "@/lib/i18n/server";
import { ForcedPasswordChange } from "./forced-password-change";

export const dynamic = "force-dynamic";
export const generateMetadata = () => pageMetadata("pageTitle.changePassword");

/**
 * Go-live G2: after an admin creates an account or resets its password, the
 * user lands here until they choose their own password. The backend refuses
 * every other route meanwhile ("Password change required"), so this page sits
 * outside the (app) shell and its data.
 */
export default async function ChangePasswordPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (!user.must_change_password) redirect("/dashboard");

  return (
    <main className="grid min-h-dvh place-items-center bg-[var(--bg)] p-6 max-[767.98px]:p-4">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex items-center justify-between gap-3">
          <BrandMark variant="full" className="[&_span:last-child]:text-[16px]" />
          <LanguageSwitch />
        </div>
        <div className="wc-panel p-6 max-[767.98px]:p-4">
          <ForcedPasswordChange username={user.username ?? ""} />
        </div>
      </div>
    </main>
  );
}
