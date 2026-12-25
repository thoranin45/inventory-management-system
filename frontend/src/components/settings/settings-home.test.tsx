import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

const me = vi.hoisted(() => ({ id: 1, username: "boss", role: "ADMIN" }));
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: me }) }));

import { NAV_ITEMS, SETTINGS_GROUPS, isSettingsGroup } from "@/lib/nav";
import { ABOUT_SETTING, SettingsHome } from "./settings-home";

beforeEach(() => {
  me.role = "ADMIN";
});

describe("SettingsHome", () => {
  it("lists every setting once, in its group, with a line on what it is about", () => {
    render(<SettingsHome />);
    expect(screen.getAllByRole("region")).toHaveLength(SETTINGS_GROUPS.length);
    const settings = NAV_ITEMS.filter((n) => isSettingsGroup(n.group));
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href")).sort()).toEqual(settings.map((n) => n.href).sort());
    expect(Object.keys(ABOUT_SETTING).sort()).toEqual(settings.map((n) => n.key).sort());
    const money = within(screen.getByRole("region", { name: "Money and accounting" }));
    expect(money.getByRole("link", { name: /^Bank accounts/ })).toHaveAttribute("href", "/settings/bank-accounts");
  });

  it("is for admins", () => {
    me.role = "WAREHOUSE";
    render(<SettingsHome />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Only an admin can change the settings.")).toBeInTheDocument();
  });
});
