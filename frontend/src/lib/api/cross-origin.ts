/**
 * Cross-site request forgery guard for the app's own `/api/*` routes (BFF,
 * auth, preferences). Those routes act with the HttpOnly session cookie, so a
 * page on another site must not be able to make the browser send a
 * state-changing request to them. `SameSite=Lax` on the cookie already stops
 * most of that; this check is the second, independent layer.
 *
 * The rule follows the browsers' own signals (same algorithm as Go's
 * `net/http.CrossOriginProtection`):
 *
 * 1. Safe methods (GET, HEAD, OPTIONS) always pass: they must not change state.
 * 2. `Sec-Fetch-Site` (sent by every current browser) decides when present:
 *    `same-origin` or `none` (typed by the user) pass, anything else
 *    (`same-site`, `cross-site`) is refused. It is set by the browser from the
 *    page and target URLs, so proxies in front of Next (nginx, Tailscale
 *    Funnel) cannot make it wrong.
 * 3. Without it (older browsers): an `Origin` header must name the same host
 *    the request was sent to. Ports are not compared, because nginx forwards
 *    `Host` without the port.
 * 4. Neither header: not a browser request (curl, scripts, Playwright's API
 *    client). Those carry no ambient cookies from another site, so they pass.
 */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hostnameOf(value: string): string | null {
  try {
    return new URL(value.includes("://") ? value : `http://${value}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isCrossOriginRequest(method: string, headers: Headers): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;

  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite !== null) return fetchSite !== "same-origin" && fetchSite !== "none";

  const origin = headers.get("origin");
  if (origin === null) return false;
  if (origin === "null") return true;

  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  const originHost = hostnameOf(origin);
  const requestHost = host ? hostnameOf(host.split(",")[0].trim()) : null;
  return originHost === null || requestHost === null || originHost !== requestHost;
}

export const CROSS_ORIGIN_MESSAGE = "Cross-site request refused.";
