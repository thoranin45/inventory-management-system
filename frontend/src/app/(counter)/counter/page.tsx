import { CounterView } from "@/components/counter/counter-view";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.counter");

export default function CounterPage() {
  return <CounterView />;
}
