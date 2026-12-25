import { notFound } from "next/navigation";

import { BillingPage } from "@/components/payments/billing-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.billingNote");

export default async function Page(props: PageProps<"/billing-notes/[id]">) {
  const { id } = await props.params;
  const noteId = Number(id);
  if (!Number.isInteger(noteId) || noteId <= 0) notFound();
  return <BillingPage key={noteId} id={noteId} />;
}
