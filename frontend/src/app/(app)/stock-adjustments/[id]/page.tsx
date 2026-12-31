import { notFound } from "next/navigation";

import { AdjustmentRequestPage } from "@/components/stock-adjustments/request-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.stockAdjustment");

export default async function Page(props: PageProps<"/stock-adjustments/[id]">) {
  const { id } = await props.params;
  const requestId = Number(id);
  if (!Number.isInteger(requestId) || requestId <= 0) notFound();
  return <AdjustmentRequestPage key={requestId} id={requestId} />;
}
