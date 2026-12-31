import { notFound } from "next/navigation";

import { TransferPage } from "@/components/transfers/transfer-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.transfer");

export default async function Page(props: PageProps<"/transfers/[id]">) {
  const { id } = await props.params;
  const transferId = Number(id);
  if (!Number.isInteger(transferId) || transferId <= 0) notFound();
  return <TransferPage key={transferId} id={transferId} />;
}
