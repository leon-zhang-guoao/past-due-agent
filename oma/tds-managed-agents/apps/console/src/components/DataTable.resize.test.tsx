import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DataTable, type ColumnDef } from "./DataTable";

vi.mock("./PageHeader", () => ({
  PageHeader: ({ toolbar, tableHeader }: { toolbar: ReactNode; tableHeader: ReactNode }) => <>{toolbar}{tableHeader}</>,
}));

const columns: ColumnDef<{ id: string; name: string }>[] = [
  { id: "id", accessorKey: "id", header: "ID", size: 100 },
  { id: "name", accessorKey: "name", header: "Name", size: 150 },
];

function renderTable(pathname = "/sessions") {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <DataTable columns={columns} data={[{ id: "s1", name: "A long session name" }]} getRowId={(row) => row.id} />
    </MemoryRouter>,
  );
}

function columnWidths() {
  return [...document.querySelectorAll("table")].map((table) =>
    [...table.querySelectorAll("col")].map((col) => (col as HTMLElement).style.width),
  );
}

describe("DataTable column resizing", () => {
  beforeEach(() => localStorage.clear());

  it("resizes the header and body together and restores the width on remount", () => {
    const view = renderTable();
    expect(columnWidths()).toEqual([["100px", "150px"], ["100px", "150px"]]);

    fireEvent.mouseDown(screen.getByRole("separator", { name: "Resize Name column" }), { clientX: 200 });
    fireEvent.mouseMove(document, { clientX: 300 });
    fireEvent.mouseUp(document, { clientX: 300 });

    expect(columnWidths()).toEqual([["100px", "250px"], ["100px", "250px"]]);
    expect(JSON.parse(localStorage.getItem("dt-sizes:/sessions") ?? "{}")).toEqual({ name: 250 });

    view.unmount();
    renderTable();
    expect(columnWidths()).toEqual([["100px", "250px"], ["100px", "250px"]]);
  });

  it("supports keyboard shrinking without changing another page's widths", () => {
    localStorage.setItem("dt-sizes:/agents", JSON.stringify({ name: 300 }));
    const view = renderTable();
    const handle = screen.getByRole("separator", { name: "Resize Name column" });

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(columnWidths()).toEqual([["100px", "130px"], ["100px", "130px"]]);
    fireEvent.mouseDown(handle, { clientX: 200 });
    fireEvent.mouseMove(document, { clientX: 100 });
    fireEvent.mouseUp(document, { clientX: 100 });
    expect(columnWidths()).toEqual([["100px", "56px"], ["100px", "56px"]]);
    expect(localStorage.getItem("dt-sizes:/agents")).toBe(JSON.stringify({ name: 300 }));

    view.unmount();
    renderTable("/agents");
    expect(columnWidths()).toEqual([["100px", "300px"], ["100px", "300px"]]);
  });
});
