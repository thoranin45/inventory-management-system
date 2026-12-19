import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/errors";
import { LanguageProvider } from "@/lib/i18n/client";

let role = "admin";
vi.mock("@/components/session-provider", () => ({ useSession: () => ({ user: { role } }) }));

const profile = {
  legal_name_th: "บริษัท ตัวอย่าง จำกัด",
  legal_name_en: null,
  tax_id: null,
  branch_code: null,
  address_th: null,
  address_en: null,
  phone: null,
  email: null,
  vat_registered: false,
  vat_rate: "7.00",
  prices_include_vat: false,
  updated_at: null as string | null,
};
const query: { data: Record<string, unknown>; isLoading: boolean; isError: boolean; error: undefined; refetch: () => void } = {
  data: profile,
  isLoading: false,
  isError: false,
  error: undefined,
  refetch: vi.fn(),
};
const updateMut = { mutateAsync: vi.fn(), isPending: false };
const uploadMut = { mutateAsync: vi.fn(), isPending: false };
const removeMut = { mutateAsync: vi.fn(), isPending: false };
// I3: the 1-baht PromptPay check QR for the saved id
const checkQuery: { data: Record<string, unknown> | undefined; isError: boolean; error: unknown } = {
  data: undefined,
  isError: false,
  error: undefined,
};

vi.mock("@/lib/query/company-profile", () => ({
  useCompanyProfile: () => query,
  useUpdateCompanyProfile: () => updateMut,
  useUploadCompanyLogo: () => uploadMut,
  useDeleteCompanyLogo: () => removeMut,
  usePromptPayCheck: () => checkQuery,
  companyLogoUrl: (v: string) => `/logo?v=${v}`,
}));

import { CompanyProfileView } from "./company-profile-view";

beforeEach(() => {
  role = "admin";
  query.data = profile;
  updateMut.mutateAsync.mockReset().mockResolvedValue({ ...profile, updated_at: "2026-11-26T07:00:00Z" });
  uploadMut.mutateAsync.mockReset().mockResolvedValue(profile);
  removeMut.mutateAsync.mockReset().mockResolvedValue(profile);
  checkQuery.data = undefined;
  checkQuery.isError = false;
});

describe("CompanyProfileView", () => {
  it("admin saves the full profile with blanks sent as null and VAT off", async () => {
    render(<CompanyProfileView />);
    expect(screen.getByText(/VAT is off/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/VAT rate/)).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/^Tax ID/), "0-1055-36092-64-1");
    await userEvent.type(screen.getByLabelText(/^Branch code/), "00000");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(updateMut.mutateAsync).toHaveBeenCalledWith({
        legal_name_th: "บริษัท ตัวอย่าง จำกัด",
        legal_name_en: null,
        tax_id: "0105536092641",
        branch_code: "00000",
        address_th_parts: null,
        address_en_parts: null,
        phone: null,
        email: null,
        vat_registered: false,
        vat_rate: "7.00",
        prices_include_vat: false,
        default_credit_days: 30,
        promptpay_id: null,
      }),
    );
  });

  it("blocks an invalid tax ID before sending", async () => {
    render(<CompanyProfileView />);
    await userEvent.type(screen.getByLabelText(/^Tax ID/), "0105536092642");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a valid 13-digit Thai tax ID")).toBeInTheDocument();
    expect(updateMut.mutateAsync).not.toHaveBeenCalled();
  });

  it("shows VAT rate and inclusive switch only when VAT-registered", async () => {
    render(<CompanyProfileView />);
    await userEvent.click(screen.getByLabelText(/VAT-registered business/));
    const rate = screen.getByLabelText("VAT rate (%)");
    await userEvent.clear(rate);
    await userEvent.type(rate, "7.001");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText(/VAT rate must be a number/)).toBeInTheDocument();
    expect(updateMut.mutateAsync).not.toHaveBeenCalled();
  });

  it("maps a backend field error onto the field", async () => {
    updateMut.mutateAsync.mockRejectedValueOnce(
      new ApiError({
        status: 422,
        message: "Validation error",
        details: [{ field: "tax_id", message: "Value error, tax_id must be a valid 13-digit Thai tax ID" }],
      }),
    );
    render(<CompanyProfileView />);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Enter a valid 13-digit Thai tax ID")).toBeInTheDocument();
  });

  it("warehouse users see the profile read only, with no Save button", () => {
    role = "warehouse";
    render(<CompanyProfileView />);
    expect(screen.getByText("Only an admin can change the company profile.")).toBeInTheDocument();
    expect(screen.getByLabelText("Legal name (Thai)")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });

  it("renders in Thai", () => {
    render(
      <LanguageProvider initialLocale="th">
        <CompanyProfileView />
      </LanguageProvider>,
    );
    expect(screen.getByRole("heading", { name: "ข้อมูลบริษัท" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^เลขประจำตัวผู้เสียภาษี/)).toBeInTheDocument();
    expect(screen.getByText(/ปิด VAT อยู่/)).toBeInTheDocument();
  });

  it("saves both addresses as parts (UI pack 3b, 3c detail fields)", async () => {
    render(<CompanyProfileView />);
    const th = screen.getByRole("group", { name: "Address (Thai)" });
    await userEvent.type(within(th).getByLabelText(/^House no/), "1");
    await userEvent.type(within(th).getByLabelText(/^Road/), "สุขุมวิท");
    await userEvent.type(within(th).getByLabelText(/^Subdistrict/), "คลองเตย");
    await userEvent.type(within(th).getByLabelText(/^District/), "คลองเตย");
    await userEvent.type(within(th).getByLabelText(/^Province/), "กรุงเทพมหานคร");
    await userEvent.type(within(th).getByLabelText(/^Postal code/), "10110");
    expect(within(th).getByTestId("address-prints-as")).toHaveTextContent(
      "1 ถนนสุขุมวิท แขวงคลองเตย เขตคลองเตย กรุงเทพมหานคร 10110",
    );
    await userEvent.keyboard("{Escape}"); // close any suggestion list
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(updateMut.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          address_th_parts: {
            house_no: "1",
            building: null,
            floor: null,
            room: null,
            moo: null,
            soi: null,
            road: "สุขุมวิท",
            line: null,
            subdistrict: "คลองเตย",
            district: "คลองเตย",
            province: "กรุงเทพมหานคร",
            postal_code: "10110",
          },
          address_en_parts: null,
        }),
      ),
    );
  });

  it("an old one-line address shows whole in More details, never split", () => {
    query.data = { ...profile, address_th: "99 ถนนพระราม 9 กรุงเทพฯ 10310", address_th_parts: null };
    render(<CompanyProfileView />);
    const th = screen.getByRole("group", { name: "Address (Thai)" });
    expect(within(th).getByLabelText(/^More details/)).toHaveValue("99 ถนนพระราม 9 กรุงเทพฯ 10310");
    expect(within(th).getByLabelText(/^House no/)).toHaveValue("");
    // without old text the field waits behind a button
    const en = screen.getByRole("group", { name: "Address (English)" });
    expect(within(en).queryByLabelText(/^More details/)).not.toBeInTheDocument();
    expect(within(en).getByRole("button", { name: "+ Add more details" })).toBeInTheDocument();
  });

  it("says that issued documents keep the seller they were issued with", () => {
    render(<CompanyProfileView />);
    expect(screen.getByTestId("profile-applies-hint")).toHaveTextContent(
      "Changes apply to documents issued from now on.",
    );
  });

  it("fills the English area names from the Thai address", async () => {
    query.data = {
      ...profile,
      address_th_parts: { house_no: "1", floor: "5", road: "สุขุมวิท", subdistrict: "คลองเตย", district: "คลองเตย",
        province: "กรุงเทพมหานคร", postal_code: "10110" },
    };
    render(<CompanyProfileView />);
    const en = screen.getByRole("group", { name: "Address (English)" });
    // the road name is typed in English by hand: the Thai one shows as a hint
    expect(within(en).getByLabelText(/^Road/)).toHaveAccessibleDescription("Type in English · Thai: สุขุมวิท");
    await userEvent.click(within(en).getByRole("button", { name: "Fill from the Thai address" }));
    await waitFor(() => expect(within(en).getByLabelText(/^Province/)).toHaveValue("Bangkok"), { timeout: 4000 });
    expect(within(en).getByLabelText(/^Subdistrict/)).toHaveValue("Khlong Toei");
    expect(within(en).getByLabelText(/^Postal code/)).toHaveValue("10110");
    // numbers carry over (before 3c the house number did not)
    expect(within(en).getByLabelText(/^House no/)).toHaveValue("1");
    expect(within(en).getByLabelText(/^Floor/)).toHaveValue("5");
    expect(within(en).getByLabelText(/^Road/)).toHaveValue("");
  });

  it("maps a backend postal code error onto the part", async () => {
    updateMut.mutateAsync.mockRejectedValueOnce(
      new ApiError({
        status: 422,
        message: "Validation error",
        details: [{ field: "address_th_parts.postal_code", message: "Value error, postal_code must be 5 digits" }],
      }),
    );
    render(<CompanyProfileView />);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const th = screen.getByRole("group", { name: "Address (Thai)" });
    expect(await within(th).findByText("Postal code must be 5 digits")).toBeInTheDocument();
  });

  it("uploads a logo, refusing other file types before sending", async () => {
    render(<CompanyProfileView />);
    expect(screen.getByText(/No logo yet/)).toBeInTheDocument();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(input, new File(["gif"], "logo.gif", { type: "image/gif" }), { applyAccept: false });
    expect(await screen.findByText("Choose a PNG, JPG or WebP image.")).toBeInTheDocument();
    expect(uploadMut.mutateAsync).not.toHaveBeenCalled();

    const png = new File([new Uint8Array([137, 80, 78, 71])], "logo.png", { type: "image/png" });
    await userEvent.upload(input, png);
    await waitFor(() => expect(uploadMut.mutateAsync).toHaveBeenCalledWith(png));
  });

  it("refuses a logo over 2 MB before sending", async () => {
    render(<CompanyProfileView />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    await userEvent.upload(input, big);
    expect(await screen.findByText("The logo file is larger than 2 MB.")).toBeInTheDocument();
    expect(uploadMut.mutateAsync).not.toHaveBeenCalled();
  });

  it("shows the stored logo with its size and a print preview, and removes it", async () => {
    query.data = { ...profile, logo: { width: 400, height: 120, byte_size: 2048, updated_at: "2026-12-11T08:00:00Z" } };
    render(<CompanyProfileView />);
    const img = screen.getByRole("img", { name: "Company logo" });
    expect(img).toHaveAttribute("src", "/logo?v=2026-12-11T08:00:00Z");
    expect(screen.getByText("400 × 120 px")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replace logo" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove logo" }));
    await waitFor(() => expect(removeMut.mutateAsync).toHaveBeenCalled());
  });

  it("warehouse users see the logo but cannot change it", () => {
    role = "warehouse";
    query.data = { ...profile, logo: { width: 400, height: 120, byte_size: 2048, updated_at: "2026-12-11T08:00:00Z" } };
    render(<CompanyProfileView />);
    expect(screen.getByRole("img", { name: "Company logo" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /logo/i })).not.toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Address (Thai)" })).getByLabelText(/^Province/)).toBeDisabled();
  });
});
