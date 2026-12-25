import { notFound } from "next/navigation";

import { ReceiptPage } from "@/components/payments/receipt-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.receipt");

export default async function Page(props: PageProps<"/payment-receipts/[id]">) {
  const { id } = await props.params;
  const receiptId = Number(id);
  if (!Number.isInteger(receiptId) || receiptId <= 0) notFound();
  return <ReceiptPage key={receiptId} id={receiptId} />;
}
