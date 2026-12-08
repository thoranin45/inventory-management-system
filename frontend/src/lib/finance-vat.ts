/**
 * Whether a finance document is VAT-bearing. Issued documents carry the seller snapshot taken at
 * issue; drafts have none yet (UAT U1), so fall back to the VAT the server computed for the draft.
 */
export function vatRegistered(seller: Record<string, unknown> | null | undefined, vatAmount: string | null | undefined): boolean {
  if (seller && typeof seller.vat_registered === "boolean") return seller.vat_registered;
  return !!vatAmount && Number(vatAmount) > 0;
}
