import { notFound } from "next/navigation";

import { PayRunPage } from "@/components/payroll/pay-run-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.payRun");

export default async function Page(props: PageProps<"/payroll/[id]">) {
  const id = Number((await props.params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  return <PayRunPage key={id} id={id} />;
}
