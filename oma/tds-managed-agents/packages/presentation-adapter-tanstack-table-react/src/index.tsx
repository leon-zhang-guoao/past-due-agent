/** @jsxImportSource react */
import { useState, type ReactNode } from "react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import {
  type ExtensionPresentationBlock,
  type TableCellValue,
  tanstackTablePayloadFor,
  numericTableCellValue,
} from "@open-managed-agents/presentation-adapter-tanstack-table";

type TableRow = Record<string, TableCellValue>;

export type TanstackTablePresentationBlockProps = {
  block: ExtensionPresentationBlock;
  renderFallback: (markdown: string) => ReactNode;
  className?: string;
  titleClassName?: string;
  tableClassName?: string;
  headerClassName?: string;
  headerCellClassName?: (align: "left" | "right" | "center") => string | undefined;
  rowClassName?: string;
  cellClassName?: (align: "left" | "right" | "center") => string | undefined;
  errorClassName?: string;
};

/** Reusable React host for the TanStack Table presentation adapter. */
export function TanstackTablePresentationBlock({
  block,
  renderFallback,
  className,
  titleClassName,
  tableClassName,
  headerClassName,
  headerCellClassName,
  rowClassName,
  cellClassName,
  errorClassName,
}: TanstackTablePresentationBlockProps) {
  const payload = tanstackTablePayloadFor(block);
  const [sorting, setSorting] = useState<SortingState>(() => payload?.initial_sort
    ? [{ id: payload.initial_sort.key, desc: payload.initial_sort.direction === "desc" }]
    : []);
  if (!payload) return <section className={className} aria-label={block.title ?? "Data table"}><p className={errorClassName}>Table configuration error: missing columns or rows.</p>{renderFallback(block.fallback_markdown)}</section>;
  const columns: ColumnDef<TableRow>[] = payload.columns.map((column) => ({
    id: column.key,
    accessorKey: column.key,
    header: column.label,
    cell: ({ getValue }) => String(getValue() ?? ""),
    sortingFn: payload.rows.every((row) => numericTableCellValue(row[column.key]) !== undefined)
      ? (left, right, id) => numericTableCellValue(left.original[id])! - numericTableCellValue(right.original[id])!
      : "alphanumeric",
    meta: { align: column.align ?? "left" },
  }));
  const table = useReactTable({ data: payload.rows, columns, state: { sorting }, onSortingChange: setSorting, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel() });
  return <section className={className} aria-label={block.title ?? "Data table"}>
    {block.title && <h3 className={titleClassName}>{block.title}</h3>}
    <table className={tableClassName}><thead className={headerClassName}>
      {table.getHeaderGroups().map((headerGroup) => <tr key={headerGroup.id}>{headerGroup.headers.map((header) => {
        const align = ((header.column.columnDef.meta as { align?: "left" | "right" | "center" } | undefined)?.align ?? "left");
        return <th key={header.id} className={headerCellClassName?.(align)}>{header.isPlaceholder ? null : header.column.getCanSort() ? <button type="button" onClick={header.column.getToggleSortingHandler()}>{flexRender(header.column.columnDef.header, header.getContext())}</button> : flexRender(header.column.columnDef.header, header.getContext())}</th>;
      })}</tr>)}
    </thead><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id} className={rowClassName}>{row.getVisibleCells().map((cell) => {
      const align = ((cell.column.columnDef.meta as { align?: "left" | "right" | "center" } | undefined)?.align ?? "left");
      return <td key={cell.id} className={cellClassName?.(align)}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>;
    })}</tr>)}</tbody></table>
  </section>;
}

export { tanstackTablePayloadFor };
