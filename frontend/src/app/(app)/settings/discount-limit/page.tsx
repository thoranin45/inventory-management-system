import { DiscountLimitView } from "@/components/settings/discount-limit-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.discountLimit");

export default function DiscountLimitPage() {
  return <DiscountLimitView />;
}
