import { MonthEndView } from "@/components/gl/month-end/month-end-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.monthEnd");

export default function MonthEndPage() {
  return <MonthEndView />;
}
