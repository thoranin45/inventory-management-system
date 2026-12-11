import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emit a self-contained server bundle (`.next/standalone`) with only the
  // traced runtime dependencies. Used by `frontend/Dockerfile` to keep the
  // demo image small (~70 MB vs ~1 GB with full node_modules). No effect on
  // `next dev` / `next start`; it is purely an additional build output.
  output: "standalone",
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
