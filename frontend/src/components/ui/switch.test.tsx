import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Switch } from "./switch";

function Harness({ onChange }: { onChange?: (v: boolean) => void }) {
  const [on, setOn] = React.useState(false);
  return (
    <Switch
      checked={on}
      onCheckedChange={(v) => {
        onChange?.(v);
        setOn(v);
      }}
      label="Scan sounds"
      description="A beep for each scan"
    />
  );
}

describe("Switch (UI pack 3)", () => {
  it("is a named switch whose description is read with it", () => {
    render(<Harness />);
    const sw = screen.getByRole("switch", { name: /Scan sounds/ });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveAccessibleDescription("A beep for each scan");
  });

  it("toggles by click and by keyboard (Space / Enter on the button)", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    const sw = screen.getByRole("switch", { name: /Scan sounds/ });
    await user.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "true");
    sw.focus();
    await user.keyboard(" ");
    expect(sw).toHaveAttribute("aria-checked", "false");
    await user.keyboard("{Enter}");
    expect(sw).toHaveAttribute("aria-checked", "true");
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([true, false, true]);
  });

  it("does nothing while disabled", async () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onChange} label="Scan sounds" disabled />);
    await userEvent.click(screen.getByRole("switch", { name: "Scan sounds" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
