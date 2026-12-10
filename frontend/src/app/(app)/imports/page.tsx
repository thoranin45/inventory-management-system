import { ImportView } from "@/components/imports/import-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.imports");

export default function Page() {
  return <ImportView />;
}
