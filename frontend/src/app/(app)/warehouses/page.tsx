import { WarehousesView } from "@/components/master-data/warehouses-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.warehouses");

export default function WarehousesPage() {
  return <WarehousesView />;
}
