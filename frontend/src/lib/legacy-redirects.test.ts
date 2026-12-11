/**
 * UI pack 3 merged "my requests" and "approvals" into one stock adjustments
 * page. Bookmarks and old links to either address must still land there.
 */
import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

describe("legacy stock adjustment addresses", () => {
  it("redirect temporarily (307, not cached forever) to the one adjustments page", async () => {
    const rules = (await nextConfig.redirects?.()) ?? [];
    const to = (source: string) => rules.find((r) => r.source === source);
    for (const source of ["/stock-adjustments/mine", "/stock-adjustments/approvals"]) {
      expect(to(source)).toMatchObject({ destination: "/stock-adjustments", permanent: false });
    }
  });
});
