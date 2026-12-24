import { notFound } from "next/navigation";

import { PurchaseOrderPage } from "@/components/purchase-orders/purchase-order-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.purchaseOrder");

export default async function Page(props: PageProps<"/purchase-orders/[id]">) {
  const { id } = await props.params;
  const poId = Number(id);
  if (!Number.isInteger(poId) || poId <= 0) notFound();
  return <PurchaseOrderPage key={poId} id={poId} />;
}
