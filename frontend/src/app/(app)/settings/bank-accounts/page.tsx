import { BankAccountsView } from "@/components/bank/accounts-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.bankAccounts");

export default function BankAccountsPage() {
  return <BankAccountsView />;
}
