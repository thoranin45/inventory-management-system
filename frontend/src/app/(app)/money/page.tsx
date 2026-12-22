import { MoneyView } from "@/components/gl/money/money-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.money");

export default function MoneyPage() {
  return <MoneyView />;
}
