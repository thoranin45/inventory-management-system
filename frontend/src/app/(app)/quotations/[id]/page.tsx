import { notFound } from "next/navigation";

import { QuotationPage } from "@/components/quotations/quotation-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.quotation");

export default async function Page(props: PageProps<"/quotations/[id]">) {
  const { id } = await props.params;
  const quotationId = Number(id);
  if (!Number.isInteger(quotationId) || quotationId <= 0) notFound();
  return <QuotationPage key={quotationId} id={quotationId} />;
}
