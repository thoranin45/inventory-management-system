import { OwnerSummaryView } from "@/components/gl/summary/owner-summary-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.ownerSummary");

export default function OwnerSummaryPage() {
  return <OwnerSummaryView />;
}
