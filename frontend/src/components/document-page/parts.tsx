import * as React from "react";

/** A line of a section: what it is at the left, its value at the right. */
export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-[5px] text-[13px]">
      <span className="flex-none text-[var(--muted)]">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  );
}

interface SectionProps {
  title: string;
  /** a small button beside the heading */
  action?: React.ReactNode;
  children: React.ReactNode;
}

function Titled({ title, action, className, children }: SectionProps & { className: string }) {
  return (
    <section aria-label={title} className={className}>
      <div className="mb-1 flex min-h-8 flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-[14px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A part of the document's sheet. */
export function Section(props: SectionProps) {
  return <Titled {...props} className="min-w-0 bg-[var(--surface)] px-6 pb-4 pt-3" />;
}

/** The same with a frame of its own, for where there is no sheet around it. */
export function Card(props: SectionProps) {
  return <Titled {...props} className="rounded-[var(--r-lg)] border border-[var(--border)] bg-[var(--surface)] px-5 pb-3 pt-4" />;
}

export function Notes({ title, text }: { title: string; text: string | null | undefined }) {
  if (!text) return null;
  return (
    <Section title={title}>
      <p className="whitespace-pre-line py-1 text-[13px] [overflow-wrap:anywhere]">{text}</p>
    </Section>
  );
}

/**
 * The sections under the lines: two beside each other where there is room, with a
 * line between them. They are as tall as each other, and a last one alone takes
 * the whole width, so there are no holes.
 */
export function Sections({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-px bg-[var(--border)] empty:hidden @min-[720px]:grid-cols-2 @min-[720px]:[&>*:last-child:nth-child(odd)]:col-span-2">
      {children}
    </div>
  );
}

/** Seldom needed: one line each at the foot of the sheet until it is pressed (`FoldSection`). */
export function Folded({ children }: { children: React.ReactNode }) {
  return <div className="px-6 empty:hidden [&>*:first-child]:border-t-0">{children}</div>;
}

export interface Fact {
  label: string;
  /** nothing is shown for one that is empty */
  value: React.ReactNode;
}

/** The days, the terms and the like, in the same place on every document. */
export function Facts({ label, facts, action }: { label: string; facts: readonly Fact[]; action?: React.ReactNode }) {
  const known = facts.filter((f) => f.value !== null && f.value !== undefined && f.value !== "");
  if (known.length === 0 && !action) return null;
  return (
    <section aria-label={label} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-6 py-4">
      <dl className="grid min-w-0 flex-[1_1_280px] grid-cols-2 gap-x-6 gap-y-3 @min-[720px]:grid-cols-4">
        {known.map((f) => (
          <div key={f.label} className="min-w-0">
            <dt className="text-[12px] text-[var(--muted)]">{f.label}</dt>
            <dd className="text-[13px] font-medium [overflow-wrap:anywhere]">{f.value}</dd>
          </div>
        ))}
      </dl>
      {action ? <div className="-ml-3 @min-[560px]:-mr-3 @min-[560px]:ml-0">{action}</div> : null}
    </section>
  );
}
