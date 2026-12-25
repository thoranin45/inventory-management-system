import * as React from "react";

/** The rows and cards of a document's page. */
export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-[var(--border)] py-[7px] text-[13px] last:border-b-0">
      <span className="flex-none text-[var(--muted)]">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  );
}

/** `action` is a small button beside the heading. */
export function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] px-5 pb-3 pt-4">
      <div className="mb-1 flex min-h-8 flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-[14px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Notes({ title, text }: { title: string; text: string | null | undefined }) {
  if (!text) return null;
  return (
    <Section title={title}>
      <p className="whitespace-pre-line py-1 text-[13px] [overflow-wrap:anywhere]">{text}</p>
    </Section>
  );
}

/** The cards under the lines: two beside each other where there is room. */
export function Cards({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-1 items-start gap-4 @min-[720px]:grid-cols-2">{children}</div>;
}
