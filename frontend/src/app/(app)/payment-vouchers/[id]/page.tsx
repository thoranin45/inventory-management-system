import { notFound } from "next/navigation";

import { VoucherPage } from "@/components/payables/voucher-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.paymentVoucher");

export default async function Page(props: PageProps<"/payment-vouchers/[id]">) {
  const { id } = await props.params;
  const voucherId = Number(id);
  if (!Number.isInteger(voucherId) || voucherId <= 0) notFound();
  return <VoucherPage key={voucherId} id={voucherId} />;
}
