"use client";

/**
 * Change the query of the page that is already open, e.g. `?status=ISSUED`.
 *
 * Every list keeps its tab, search, sort and page in the address. The pages
 * themselves read none of it on the server, so asking the server for the page
 * again (`router.replace`) only made each tab click wait for a round trip
 * before anything moved. `history.replaceState` is Next.js's own way to do
 * this: `useSearchParams` follows it at once and no request is made.
 *
 * Only for the same path. To open another page use the router.
 */
export function replaceQuery(pathname: string, params: URLSearchParams | string) {
  const query = params.toString();
  window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
}
