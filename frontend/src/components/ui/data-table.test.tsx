import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DataTable, type Column } from "./data-table";

type Row = { id: number; sku: string; qty: number };
const rows: Row[] = [
  { id: 1, sku: "B", qty: 30 },
  { id: 2, sku: "A", qty: 10 },
  { id: 3, sku: "C", qty: 20 },
];
const columns: Column<Row>[] = [
  { key: "sku", header: "SKU", cell: (r) => r.sku, sortVal: (r) => r.sku },
  { key: "qty", header: "Qty", align: "right", cell: (r) => String(r.qty), sortVal: (r) => r.qty },
];

function bodyKeys() {
  return screen
    .getAllByRole("row")
    .slice(1) // drop the header row
    .map((tr) => within(tr).getAllByRole("cell")[0].textContent);
}

describe("DataTable — internal three-state sort", () => {
  it("DEFAULT (input order) → DESC → ASC → DEFAULT, with aria-sort", async () => {
    const user = userEvent.setup();
    render(<DataTable columns={columns} rows={rows} getRowKey={(r) => String(r.id)} />);

    expect(bodyKeys()).toEqual(["B", "A", "C"]); // as provided

    // aria-sort lives on the column header; the sort control is a button inside it.
    const qtyHeader = screen.getByRole("columnheader", { name: /qty/i });
    const qtySort = within(qtyHeader).getByRole("button", { name: /qty/i });
    await user.click(qtySort); // DESC
    expect(qtyHeader).toHaveAttribute("aria-sort", "descending");
    expect(bodyKeys()).toEqual(["B", "C", "A"]); // 30,20,10

    await user.click(qtySort); // ASC
    expect(qtyHeader).toHaveAttribute("aria-sort", "ascending");
    expect(bodyKeys()).toEqual(["A", "C", "B"]); // 10,20,30

    await user.click(qtySort); // DEFAULT
    expect(qtyHeader).toHaveAttribute("aria-sort", "none");
    expect(bodyKeys()).toEqual(["B", "A", "C"]);
  });

  it("keyboard (Enter, then Space) drives the same cycle", async () => {
    const user = userEvent.setup();
    render(<DataTable columns={columns} rows={rows} getRowKey={(r) => String(r.id)} />);
    const skuHeader = screen.getByRole("columnheader", { name: /sku/i });
    const skuSort = within(skuHeader).getByRole("button", { name: /sku/i });
    skuSort.focus();
    await user.keyboard("{Enter}");
    expect(skuHeader).toHaveAttribute("aria-sort", "descending");
    expect(bodyKeys()).toEqual(["C", "B", "A"]);
    await user.keyboard(" ");
    expect(skuHeader).toHaveAttribute("aria-sort", "ascending");
    expect(bodyKeys()).toEqual(["A", "B", "C"]);
  });

  it("does not put a button role on the header cell itself (axe aria-allowed-attr)", () => {
    render(<DataTable columns={columns} rows={rows} getRowKey={(r) => String(r.id)} />);
    for (const header of screen.getAllByRole("columnheader")) {
      expect(header).not.toHaveAttribute("role");
      expect(header).not.toHaveAttribute("tabindex");
    }
  });
});

describe("DataTable — clickable rows (onRowActivate)", () => {
  type ActionRow = Row & { label: string };
  const actionRows: ActionRow[] = rows.map((r) => ({ ...r, label: `Item ${r.sku}` }));
  const withControl = (onEdit: (r: ActionRow) => void): Column<ActionRow>[] => [
    { key: "label", header: "Item", cell: (r) => r.label },
    {
      key: "edit",
      header: "",
      cell: (r) => (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEdit(r);
          }}
        >
          Edit {r.sku}
        </button>
      ),
    },
  ];

  it("keeps table row semantics: no role=button wrapping the row's own controls", () => {
    render(
      <DataTable columns={withControl(vi.fn())} rows={actionRows} getRowKey={(r) => String(r.id)} onRowActivate={vi.fn()} />,
    );
    const row = screen.getByRole("row", { name: /Item B/ });
    expect(row).not.toHaveAttribute("role");
    expect(row).toHaveAttribute("tabindex", "0");
    expect(within(row).getByRole("button", { name: "Edit B" })).toBeInTheDocument();
  });

  it("opens the row on click and on Enter, but Enter on a control inside it only runs that control", async () => {
    const user = userEvent.setup();
    const onActivate = vi.fn();
    const onEdit = vi.fn();
    render(
      <DataTable columns={withControl(onEdit)} rows={actionRows} getRowKey={(r) => String(r.id)} onRowActivate={onActivate} />,
    );
    const row = screen.getByRole("row", { name: /Item A/ });

    await user.click(within(row).getByText("Item A"));
    expect(onActivate).toHaveBeenLastCalledWith(actionRows[1]);

    row.focus();
    await user.keyboard("{Enter}");
    expect(onActivate).toHaveBeenCalledTimes(2);

    within(row).getByRole("button", { name: "Edit A" }).focus();
    await user.keyboard("{Enter}");
    expect(onEdit).toHaveBeenCalledWith(actionRows[1]);
    expect(onActivate).toHaveBeenCalledTimes(2); // not opened again
  });
});

describe("DataTable — mobile card fallback", () => {
  it("renders renderCard() output when the viewport is mobile", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((q: string) => ({
      matches: q.includes("1023.98"), // mobile
      media: q,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(r) => String(r.id)}
        renderCard={(r) => ({ title: `Card ${r.sku}`, meta: <span>qty {r.qty}</span> })}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Card B")).toBeInTheDocument();
    expect(screen.getByText("qty 10")).toBeInTheDocument();
    // No onRowActivate: a card is not a button that does nothing.
    expect(screen.queryByRole("button")).toBeNull();
    vi.restoreAllMocks();
  });

  it("opens a card from its title button without nesting the card's links inside a button", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((q: string) => ({
      matches: q.includes("1023.98"), // mobile
      media: q,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const user = userEvent.setup();
    const onActivate = vi.fn();
    render(
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(r) => String(r.id)}
        onRowActivate={onActivate}
        renderCard={(r) => ({ title: `Card ${r.sku}`, meta: <a href={`/doc/${r.id}`}>Doc {r.sku}</a> })}
      />,
    );
    const open = screen.getByRole("button", { name: "Card B" });
    const link = screen.getByRole("link", { name: "Doc B" });
    expect(open).not.toContainElement(link);
    expect(link.closest("button")).toBeNull();

    await user.click(open);
    expect(onActivate).toHaveBeenCalledWith(rows[0]);
    vi.restoreAllMocks();
  });
});

describe("DataTable — states", () => {
  it("shows the empty state", () => {
    render(<DataTable columns={columns} rows={[]} getRowKey={(r) => String(r.id)} emptyMessage="Nothing." />);
    expect(screen.getByText("Nothing.")).toBeInTheDocument();
  });
});

describe("DataTable — Concept B tablet layout (D-R4-5)", () => {
  const mockWidth = (width: number) =>
    vi.spyOn(window, "matchMedia").mockImplementation((q: string) => ({
      matches: Number(/max-width: ([\d.]+)px/.exec(q)?.[1] ?? Infinity) >= width,
      media: q,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  const cards = (r: (typeof rows)[number]) => ({ title: `Card ${r.sku}`, meta: <span>qty {r.qty}</span> });

  it("opt-in 'table' keeps the table on iPad (834 px)", () => {
    mockWidth(834);
    render(<DataTable columns={columns} rows={rows} getRowKey={(r) => String(r.id)} renderCard={cards} tabletLayout="table" />);
    expect(screen.getByRole("table")).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("opt-in 'table' still uses cards on a phone (390 px)", () => {
    mockWidth(390);
    render(<DataTable columns={columns} rows={rows} getRowKey={(r) => String(r.id)} renderCard={cards} tabletLayout="table" />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Card B")).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("the default is unchanged: cards on iPad for every other screen", () => {
    mockWidth(834);
    render(<DataTable columns={columns} rows={rows} getRowKey={(r) => String(r.id)} renderCard={cards} />);
    expect(screen.queryByRole("table")).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("DataTable — fitColumns (UI-QA-1)", () => {
  const wide: Column<Row>[] = [
    { key: "sku", header: "SKU", cell: (r) => r.sku },
    { key: "note", header: "Note", secondary: true, cell: () => "secondary" },
    { key: "qty", header: "Qty", align: "right", cell: (r) => String(r.qty) },
  ];
  const desktop = () =>
    vi.spyOn(window, "matchMedia").mockImplementation((q: string) => ({
      matches: false, // 1440 px: no max-width query matches
      media: q,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  // jsdom has no layout: the table's box reports the stubbed sizes.
  const sizes = (scrollWidth: number, clientWidth: number) => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scrollWidth);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(clientWidth);
  };

  it("hides secondary columns on a desktop when all the columns do not fit the box", () => {
    desktop();
    sizes(1210, 1154);
    render(<DataTable columns={wide} rows={rows} getRowKey={(r) => String(r.id)} fitColumns />);
    expect(screen.queryByRole("columnheader", { name: "Note" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Qty" })).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("keeps every column when they fit, and without the opt-in", () => {
    desktop();
    sizes(1100, 1154);
    const { unmount } = render(<DataTable columns={wide} rows={rows} getRowKey={(r) => String(r.id)} fitColumns />);
    expect(screen.getByRole("columnheader", { name: "Note" })).toBeInTheDocument();
    unmount();
    sizes(1210, 1154);
    render(<DataTable columns={wide} rows={rows} getRowKey={(r) => String(r.id)} />);
    expect(screen.getByRole("columnheader", { name: "Note" })).toBeInTheDocument();
    vi.restoreAllMocks();
  });
});

describe("DataTable — soft change of rows", () => {
  const table = (data: typeof rows, props: { isLoading?: boolean; isSwitching?: boolean } = {}) => (
    <DataTable columns={columns} rows={data} getRowKey={(r) => String(r.id)} {...props} />
  );
  const animate = vi.fn<(frames: unknown) => { cancel: () => void }>(() => ({ cancel: vi.fn() }));
  const moved = () => animate.mock.contexts as unknown as HTMLElement[];
  beforeEach(() => {
    animate.mockClear();
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  });
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  });

  it("a new row fades in alone; a row kept by key is the same element and stays still", () => {
    const { rerender } = render(table(rows));
    expect(animate).not.toHaveBeenCalled(); // the page itself fades in
    const bodyRows = () => screen.getAllByRole("row").slice(1);
    const rowB = bodyRows()[0];

    rerender(table([{ ...rows[0], qty: 31 }, ...rows.slice(1), { id: 4, sku: "D", qty: 5 }]));
    expect(bodyRows()[0]).toBe(rowB);
    expect(within(bodyRows()[0]).getByText("31")).toBeInTheDocument();
    expect(moved()).toEqual([bodyRows().at(-1)]);
  });

  it("another tab's rows fade in as one block, not row by row", () => {
    const { rerender, container } = render(table(rows));
    rerender(table([{ id: 8, sku: "X", qty: 1 }, { id: 9, sku: "Y", qty: 2 }]));
    expect(moved()).toEqual([container.querySelector(".wc-list-body")]);
    expect(animate.mock.calls[0][0]).toEqual([{ opacity: 0.5 }, { opacity: 1 }]);
  });

  it("does not move when the user asked for reduced motion", () => {
    const before = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...before?.(q), matches: q.includes("reduce"), addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
    const { rerender } = render(table(rows));
    rerender(table([{ id: 8, sku: "X", qty: 1 }]));
    expect(screen.getByText("X")).toBeInTheDocument();
    expect(animate).not.toHaveBeenCalled();
    window.matchMedia = before;
  });

  it("dims the old rows only while another tab's rows are on their way", () => {
    const { rerender, container } = render(table(rows, { isSwitching: true }));
    expect(container.querySelector(".wc-list-body")).toHaveAttribute("data-switching");
    rerender(table(rows));
    expect(container.querySelector(".wc-list-body")).not.toHaveAttribute("data-switching");
  });

  it("shows grey rows, announced as loading, before the first page of rows", () => {
    render(table([], { isLoading: true }));
    expect(screen.getByRole("status")).toHaveTextContent(/loading/i);
    expect(screen.queryByRole("table")).toBeNull();
  });
});
