import { notFound } from "next/navigation";

import { SalesOrderPage } from "@/components/sales/sales-order-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.salesOrder");

export default async function Page(props: PageProps<"/sales/[id]">) {
  const { id } = await props.params;
  const orderId = Number(id);
  if (!Number.isInteger(orderId) || orderId <= 0) notFound();
  return <SalesOrderPage key={orderId} id={orderId} />;
}
