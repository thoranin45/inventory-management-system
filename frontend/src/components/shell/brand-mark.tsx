import { cn } from "@/lib/utils";

/**
 * The single source of the AKKRATHARA brand lockup. Login and the app shell
 * both render this so there is one place to change the mark or wordmark.
 *
 * The AK mark has no background of its own: its letters take the colour of the
 * text around it, so it reads on the light and the dark theme. The arm of the K
 * is the brand's bright green, which is not a colour of the app's palette.
 */
export function BrandMark({
  variant = "full",
  className,
}: {
  /** "full" = mark + AKKRATHARA wordmark · "compact" = mark only */
  variant?: "full" | "compact";
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-[9px]", className)}>
      <svg viewBox="3 19 94 62" role="img" aria-label="AKKRATHARA" className="h-[24px] w-auto flex-none">
        <path fill="currentColor" fillRule="evenodd" d="M36 21H56V79H44V67H25.5L18.9 79H5ZM44 32.5L31.1 56H44Z" />
        <path fill="currentColor" d="M60 50.5L67.5 43L95 79H80L60 53.5Z" />
        <path fill="#17d890" d="M60 45.5V30L69 21H86Z" />
      </svg>
      {variant === "full" ? (
        <span className="text-[15px] font-semibold tracking-[0.02em]">AKKRATHARA</span>
      ) : null}
    </span>
  );
}
