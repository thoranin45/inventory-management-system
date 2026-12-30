import { Suspense } from "react";

import { EmployeesView } from "@/components/payroll/employees-view";
import { LoadingState } from "@/components/ui/states";
import { Msg } from "@/components/ui/msg";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.employees");

export default function Page() {
  return (
    <Suspense fallback={<LoadingState label={<Msg k="payroll.loading" />} />}>
      <EmployeesView />
    </Suspense>
  );
}
