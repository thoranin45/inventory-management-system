import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { LanguageProvider } from "@/lib/i18n/client";
import { ChangePasswordForm } from "./change-password-form";

const fetchMock = vi.fn();

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

async function fill(current: string, next: string, again = next) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Current password"), current);
  await user.type(screen.getByLabelText("New password"), next);
  await user.type(screen.getByLabelText("Type the new password again"), again);
  await user.click(screen.getByRole("button", { name: "Change password" }));
}

describe("ChangePasswordForm (G2)", () => {
  it("posts only the current and new password to the BFF, then reports the user", async () => {
    const onDone = vi.fn();
    fetchMock.mockResolvedValue(
      reply(200, { success: true, data: { user: { id: 3, username: "somchai", role: "WAREHOUSE", is_active: true } } }),
    );
    render(<ChangePasswordForm onDone={onDone} />);
    await fill("temp-pass-2026", "my-own-password");

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: 3, must_change_password: false })));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/auth/change-password");
    expect(JSON.parse(init.body)).toEqual({ current_password: "temp-pass-2026", new_password: "my-own-password" });
  });

  it("checks the rules before sending", async () => {
    render(<ChangePasswordForm onDone={vi.fn()} />);
    await fill("temp-pass-2026", "short", "short");
    expect(await screen.findByText("Use at least 10 characters")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("New password"));
    await userEvent.type(screen.getByLabelText("New password"), "my-own-password");
    await userEvent.clear(screen.getByLabelText("Type the new password again"));
    await userEvent.type(screen.getByLabelText("Type the new password again"), "my-own-passwerd");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("The two new passwords are different")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a wrong current password under its field, in Thai too", async () => {
    fetchMock.mockResolvedValue(reply(400, { success: false, message: "Current password is incorrect", errors: [] }));
    render(
      <LanguageProvider initialLocale="th">
        <ChangePasswordForm onDone={vi.fn()} />
      </LanguageProvider>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("รหัสผ่านปัจจุบัน"), "not-my-password");
    await user.type(screen.getByLabelText("รหัสผ่านใหม่"), "my-own-password");
    await user.type(screen.getByLabelText("พิมพ์รหัสผ่านใหม่อีกครั้ง"), "my-own-password");
    await user.click(screen.getByRole("button", { name: "เปลี่ยนรหัสผ่าน" }));
    expect(await screen.findByText("รหัสผ่านปัจจุบันไม่ถูกต้อง")).toBeInTheDocument();
    expect(screen.getByLabelText("รหัสผ่านปัจจุบัน")).toHaveAttribute("aria-invalid", "true");
  });

  it("explains the rate limit", async () => {
    fetchMock.mockResolvedValue(reply(429, { success: false, message: "Too many requests", errors: [] }));
    render(<ChangePasswordForm onDone={vi.fn()} />);
    await fill("temp-pass-2026", "my-own-password");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many tries. Wait 5 minutes, then try again.");
  });
});
