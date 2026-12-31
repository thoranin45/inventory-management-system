import { notFound } from "next/navigation";

import { BillPage } from "@/components/payables/bill-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.supplierBill");

export default async function Page(props: PageProps<"/supplier-bills/[id]">) {
  const { id } = await props.params;
  const billId = Number(id);
  if (!Number.isInteger(billId) || billId <= 0) notFound();
  return <BillPage key={billId} id={billId} />;
}
