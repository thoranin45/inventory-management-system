import { notFound } from "next/navigation";

import { EntryPage } from "@/components/gl/entry-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.journalEntry");

export default async function Page(props: PageProps<"/journal/[id]">) {
  const { id } = await props.params;
  const entryId = Number(id);
  if (!Number.isInteger(entryId) || entryId <= 0) notFound();
  return <EntryPage key={entryId} id={entryId} />;
}
