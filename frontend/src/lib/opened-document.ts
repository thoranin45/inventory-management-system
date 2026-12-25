import { redirect } from "next/navigation";

/** Links from before the documents had pages of their own: `/invoices?open=5` leads to `/invoices/5`. */
export async function toOpenedDocument(list: string, searchParams: Promise<{ open?: string | string[] }>) {
  const { open } = await searchParams;
  if (typeof open === "string" && /^[1-9]\d*$/.test(open)) redirect(`${list}/${open}`);
}
