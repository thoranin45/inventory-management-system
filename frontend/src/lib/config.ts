import "server-only";

/**
 * Server-only configuration. None of these are exposed to the browser
 * (no NEXT_PUBLIC_ prefix). Imported exclusively by Route Handlers and
 * Server Components.
 */
export const serverConfig = {
  /** FastAPI base URL, no trailing slash. */
  apiBaseUrl: (process.env.API_BASE_URL ?? "http://localhost:8081").replace(/\/+$/, ""),
  /** HttpOnly cookie that holds the FastAPI bearer token. */
  sessionCookieName: process.env.SESSION_COOKIE_NAME ?? "wc_session",
  /** Mark the session cookie Secure (production / https). */
  cookieSecure: process.env.COOKIE_SECURE === "1" || process.env.NODE_ENV === "production",
  /**
   * Longest wait for one FastAPI call (headers and body). Just under nginx's
   * 60 s `proxy_read_timeout`, so a hung backend gets a clear JSON 504 from the
   * BFF instead of nginx's HTML page, and the server stops waiting too.
   */
  apiTimeoutMs: parseTimeout(process.env.API_TIMEOUT_MS, 55_000),
} as const;

function parseTimeout(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export const API_V1 = "/api/v1";
