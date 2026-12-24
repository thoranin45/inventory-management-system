"use client";

import * as React from "react";
import { Package } from "lucide-react";

import { imageSrc } from "@/lib/product-image";
import { cn } from "@/lib/utils";

/** The product's picture, or a box where there is none. Decoration: the name is always beside it. */
export function ProductThumb({ url, className }: { url: string | null | undefined; className?: string }) {
  const src = imageSrc(url);
  const [broken, setBroken] = React.useState<string | null>(null);
  return (
    <span
      aria-hidden
      className={cn(
        "grid flex-none place-items-center overflow-hidden rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface-sunken)] text-[var(--faint)]",
        className,
      )}
    >
      {src && src !== broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="h-full w-full object-cover" onError={() => setBroken(src)} />
      ) : (
        <Package strokeWidth={1.5} className="h-1/2 w-1/2" />
      )}
    </span>
  );
}
