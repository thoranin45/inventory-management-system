/**
 * The backend stores `image_url` as `/uploads/products/product_<id>.<ext>`
 * (server root, outside /api/v1). We render it through the BFF passthrough so
 * the browser never talks to FastAPI directly.
 */
export function imageSrc(imageUrl: string | null | undefined): string | null {
  if (!imageUrl) return null;
  if (/^https?:\/\//i.test(imageUrl)) return imageUrl;
  const m = /uploads\/products\/([A-Za-z0-9._-]+)$/.exec(imageUrl);
  return m ? `/api/bff/uploads/products/${m[1]}` : null;
}
