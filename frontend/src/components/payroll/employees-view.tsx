"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { PageHeader } from "@/components/ui/page-header";
import { MoneyDisplay } from "@/components/ui/quantity-display";
import { StatusBadge } from "@/components/ui/status-badge";
import type { EmployeeRow } from "@/lib/api/schemas/payroll";
import { useT } from "@/lib/i18n/client";
import { useEmployees } from "@/lib/query/payroll";
import { EmployeeDialog } from "./employee-form";
import { basisKey, OwnerBadge, PayrollGate } from "./payroll-parts";

/** `/employees`: everyone the shop pays, the owner first. */
export function EmployeesView() {
  const t = useT();
  return (
    <PayrollGate title={t("payroll.employeesTitle")}>
      <Register />
    </PayrollGate>
  );
}

function Register() {
  const t = useT();
  const router = useRouter();
  const { data, isLoading, isError, error, refetch } = useEmployees();
  const [adding, setAdding] = React.useState(false);
  const open = (id: number) => router.push(`/employees/${id}`);

  const name = (e: EmployeeRow) => (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="font-medium">{e.full_name}{e.nickname ? ` (${e.nickname})` : ""}</span>
      <OwnerBadge kind={e.kind} />
    </span>
  );
  const status = (e: EmployeeRow) => <StatusBadge tone={e.is_active ? "success" : "neutral"} label={t(e.is_active ? "payroll.working" : "payroll.left")} />;
  const columns: Column<EmployeeRow>[] = [
    { key: "name", header: t("payroll.colName"), cell: (e) => <>{name(e)}<div className="mono text-[12px] text-[var(--muted)]">{e.employee_code}</div></> },
    { key: "position", header: t("payroll.colPosition"), cell: (e) => e.position ?? "—", secondary: true },
    { key: "basis", header: t("payroll.colBasis"), cell: (e) => (e.current_rate ? t(basisKey(e.current_rate.pay_basis)) : "—") },
    { key: "rate", header: t("payroll.colRate"), align: "right", cell: (e) => <MoneyDisplay value={e.current_rate?.amount} /> },
    { key: "status", header: t("payroll.colStatus"), cell: status },
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("payroll.employeesTitle")}
        subtitle={t("payroll.employeesSubtitle")}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            <UserPlus aria-hidden className="h-4 w-4" />
            {t("payroll.add")}
          </Button>
        }
      />
      <DataTable
        columns={columns}
        rows={data ?? []}
        getRowKey={(e) => String(e.id)}
        onRowActivate={(e) => open(e.id)}
        isLoading={isLoading}
        error={isError ? error : undefined}
        onRetry={() => void refetch()}
        emptyMessage={t("payroll.employeesEmpty")}
        tabletLayout="table"
        renderCard={(e) => ({
          title: name(e),
          badge: status(e),
          meta: (
            <>
              <span>{e.position ?? e.employee_code}</span>
              {e.current_rate ? <span>{t(basisKey(e.current_rate.pay_basis))} <MoneyDisplay value={e.current_rate.amount} className="font-medium" /></span> : null}
            </>
          ),
        })}
      />
      <EmployeeDialog
        open={adding}
        employee={null}
        kind={data?.some((e) => e.kind === "OWNER") ? "EMPLOYEE" : "OWNER"}
        onClose={() => setAdding(false)}
        onSaved={(e) => open(e.id)}
      />
    </div>
  );
}
