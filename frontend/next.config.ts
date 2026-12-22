import type { NextConfig } from "next";

/**
 * What a page of this app may load. Everything comes from the app itself, so a
 * script that got into a page could not load more code or send data to another
 * site. Next.js and the theme switch use inline scripts, hence 'unsafe-inline'
 * (nonces would need every page rendered per request). blob: is for picture
 * previews and for printing a PDF through a hidden frame.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-src blob:",
  "object-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // Do not name the framework in every response.
  poweredByHeader: false,
  // Emit a self-contained server bundle (`.next/standalone`) with only the
  // traced runtime dependencies. Used by `frontend/Dockerfile` to keep the
  // demo image small (~70 MB vs ~1 GB with full node_modules). No effect on
  // `next dev` / `next start`; it is purely an additional build output.
  output: "standalone",
  // proxy.ts runs before /api/*, and Next then keeps only the first 10 MB of a
  // request body (the rest is dropped, not refused). A 10 MB attached file plus
  // its form fields is a little more. Nginx still refuses anything over 20 MB.
  experimental: { proxyClientMaxBodySize: "12mb" },
  // Pages and assets only: /api/* and /d/{token} answer with data and files.
  // Not in `next dev`, whose hot reload needs eval.
  async headers() {
    if (process.env.NODE_ENV !== "production") return [];
    return [
      {
        source: "/((?!api/|d/).*)",
        headers: [{ key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY }],
      },
    ];
  },
  // UI pack 3: "my requests" and "approvals" became one stock adjustments page.
  // Old links and bookmarks keep working; query strings (e.g. ?status=) pass through.
  // Temporary (307) so browsers do not cache them forever.
  async redirects() {
    return [
      { source: "/stock-adjustments/mine", destination: "/stock-adjustments", permanent: false },
      { source: "/stock-adjustments/approvals", destination: "/stock-adjustments", permanent: false },
    ];
  },
};

export default nextConfig;
