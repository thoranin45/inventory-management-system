import { BankView } from "@/components/bank/bank-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.bank");

export default function BankPage() {
  return <BankView />;
}
