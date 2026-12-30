"use client";

import * as React from "react";
import { ChevronLeft, Copy, Minus, Package, Plus, Trash2 } from "lucide-react";

import { isQuantity, type ShopChoice, type ShopProduct, type ToPay } from "@/lib/api/schemas/shop";
import { plainNumber } from "@/lib/api/schemas/units";
import { compareDecimals, subtractDecimals, sumDecimals } from "@/lib/decimal";
import { useI18n, useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";

const MOST = "999999";

export function Top({ title, onBack, children }: { title: string; onBack?: () => void; children?: React.ReactNode }) {
  const t = useT();
  return (
    <div className="wc-shop-top">
      <header className="flex h-14 items-center gap-1 bg-[#10191a] px-2 text-white">
        {onBack ? (
          <button type="button" aria-label={t("shop.back")} onClick={onBack} className="grid h-11 w-11 flex-none place-items-center rounded-[12px]">
            <ChevronLeft aria-hidden className="h-6 w-6" />
          </button>
        ) : null}
        <h1 className={cn("flex-1 truncate text-[18px] font-semibold", !onBack && "pl-2")}>{title}</h1>
      </header>
      {children}
    </div>
  );
}

export function BigButton({ className, quiet, ...props }: React.ComponentProps<"button"> & { quiet?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        "flex min-h-12 w-full items-center justify-center gap-3 rounded-[12px] px-4 text-[16px] font-semibold disabled:opacity-50",
        quiet ? "text-[var(--accent)]" : "bg-[var(--primary)] text-[var(--primary-fg)]",
        className,
      )}
      {...props}
    />
  );
}

export function Notice({ tone = "warning", children }: { tone?: "warning" | "danger"; children: React.ReactNode }) {
  return (
    <p
      role={tone === "danger" ? "alert" : "status"}
      className={cn("rounded-[12px] p-3 text-[15px]", tone === "danger" ? "bg-[var(--danger-subtle)] text-[var(--danger)]" : "bg-[var(--warning-subtle)] text-[var(--warning)]")}
    >
      {children}
    </p>
  );
}

/** What a customer sees of one thing to pay, next to its amount. */
export function PayState({ state, refused }: Pick<ToPay, "state" | "refused">) {
  const t = useT();
  if (state === "CHECKING") return <Notice>{t("shop.payChecking")}</Notice>;
  return refused ? <Notice tone="danger">{t("shop.payRefused", { reason: refused })}</Notice> : null;
}

export function Card({ label, heading, children }: { label: string; heading?: boolean; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-4">
      {heading ? <h2 className="font-semibold">{label}</h2> : null}
      {children}
    </section>
  );
}

export function Field({ id, label, error, children }: { id: string; label: string; error?: string | false; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {children}
      {error ? (
        <span id={`${id}-error`} className="text-[14px] text-[var(--danger)]">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // not allowed here: the number can still be selected
    }
  };
  return (
    <button type="button" onClick={() => void copy()} className="flex h-11 flex-none items-center gap-2 rounded-[12px] border border-[var(--border-strong)] px-3 font-semibold">
      <Copy aria-hidden className="h-4 w-4" />
      <span aria-live="polite">{t(copied ? "shop.copied" : "shop.copy")}</span>
    </button>
  );
}

/** Leaves for LINE or Messenger, so it is a link and not a button. */
export function SignInLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className="flex min-h-12 w-full items-center justify-center rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-center font-semibold">
      {children}
    </a>
  );
}

/** The day an order was sent, in the shop's time. */
export function useOrderDate() {
  const { locale } = useI18n();
  return (at: string) => new Date(at).toLocaleDateString(locale === "th" ? "th-TH" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok" });
}

export function Picture({ product, size }: { product: ShopProduct; size: 64 | 88 }) {
  const [broken, setBroken] = React.useState(false);
  return (
    <span className="grid flex-none place-items-center overflow-hidden rounded-[12px] bg-[var(--surface-sunken)] text-[var(--muted)]" style={{ width: size, height: size }}>
      {product.has_image && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/public/shop/images/${product.id}`} alt="" width={size} height={size} loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover" />
      ) : (
        <Package aria-hidden className="h-7 w-7" />
      )}
    </span>
  );
}

/** "carton (12 bottle)": what one of it is */
export function useUnitText() {
  const t = useT();
  return (product: ShopProduct, choice: ShopChoice) => {
    const name = choice.unit_name ?? t("shop.piece");
    if (!choice.factor) return name;
    const own = product.choices.find((c) => c.unit_id === null)?.unit_name;
    return own ? t("shop.unitHolds", { unit: name, count: plainNumber(choice.factor), base: own }) : name;
  };
}

/**
 * How many: − and + go by one, and the number can be typed (0.5 of a kilo). What is typed counts
 * only while it is a quantity; leaving the field puts the last good one back.
 */
export function Stepper({ value, onChange, onRemove, name }: { value: string; onChange: (v: string) => void; onRemove?: () => void; name: string }) {
  const t = useT();
  const [typed, setTyped] = React.useState<string | null>(null);
  const last = compareDecimals(value, "1") <= 0;
  const button = "grid h-11 w-11 flex-none place-items-center rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface)] disabled:opacity-40";
  const step = (next: string) => {
    setTyped(null);
    onChange(plainNumber(next));
  };
  return (
    <div className="flex flex-none items-center gap-2">
      {last && onRemove ? (
        <button type="button" aria-label={t("shop.remove", { name })} onClick={onRemove} className={button}>
          <Trash2 aria-hidden className="h-5 w-5" />
        </button>
      ) : (
        <button type="button" aria-label={t("shop.less", { name })} disabled={last} onClick={() => step(compareDecimals(value, "2") < 0 ? "1" : subtractDecimals(value, "1"))} className={button}>
          <Minus aria-hidden className="h-5 w-5" />
        </button>
      )}
      <input
        inputMode="decimal"
        aria-label={t("shop.howMany", { name })}
        value={typed ?? value}
        onChange={(e) => {
          const text = e.target.value.trim();
          setTyped(text);
          if (isQuantity(text)) onChange(plainNumber(text));
        }}
        onBlur={() => setTyped(null)}
        className="tnum !min-h-11 !w-[72px] !px-1 text-center font-semibold"
      />
      <button type="button" aria-label={t("shop.more", { name })} disabled={compareDecimals(value, subtractDecimals(MOST, "1")) > 0} onClick={() => step(sumDecimals([value, "1"]))} className={button}>
        <Plus aria-hidden className="h-5 w-5" />
      </button>
    </div>
  );
}
