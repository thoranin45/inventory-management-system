import { notFound } from "next/navigation";

import { EmployeePage } from "@/components/payroll/employee-page";
import { pageMetadata } from "@/lib/i18n/server";

export const generateMetadata = () => pageMetadata("pageTitle.employee");

export default async function Page(props: PageProps<"/employees/[id]">) {
  const id = Number((await props.params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  return <EmployeePage key={id} id={id} />;
}
