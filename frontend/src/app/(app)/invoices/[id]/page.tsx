import { notFound } from "next/navigation";

import { InvoicePage } from "@/components/invoices/invoice-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.invoice");

export default async function Page(props: PageProps<"/invoices/[id]">) {
  const { id } = await props.params;
  const invoiceId = Number(id);
  if (!Number.isInteger(invoiceId) || invoiceId <= 0) notFound();
  return <InvoicePage key={invoiceId} id={invoiceId} />;
}
