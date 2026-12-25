import { notFound } from "next/navigation";

import { AdjustmentPage } from "@/components/invoices/adjustment-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.adjustment");

export default async function Page(props: PageProps<"/adjustment-notes/[id]">) {
  const { id } = await props.params;
  const noteId = Number(id);
  if (!Number.isInteger(noteId) || noteId <= 0) notFound();
  return <AdjustmentPage key={noteId} id={noteId} />;
}
