import { StatementImportView } from "@/components/bank/import-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.bankImport");

export default function BankImportPage() {
  return <StatementImportView />;
}
