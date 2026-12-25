import { SettingsHome } from "@/components/settings/settings-home";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.settings");

export default function SettingsPage() {
  return <SettingsHome />;
}
