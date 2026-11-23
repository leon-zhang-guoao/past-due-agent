import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useOutletContext } from "react-router";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeOffIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type Table as TanstackTable,
  type SortingState,
  type ColumnSizingState,
  type VisibilityState,
} from "@tanstack/react-table";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";

import { EmptyState, type EmptyStateKind } from "./EmptyState";
import { PageHeader } from "./PageHeader";
import { Skeleton } from "./Skeleton";
import { cn } from "@/lib/utils";
import { useLocation } from "react-router";
import type { AppOutletContext } from "./AppShell";

/**
 * DataTable — list page chrome with a frozen, column-aligned header.
 *
 * Built on TanStack Table (headless) + shadcn `<Table>` primitives.
 * Used when a page wants:
 *
 *   - A header pinned outside the scroll container (Excel-style frozen
 *     first row, never moves as the body scrolls).
 *   - A toolbar with a server-side global search box, page-specific
 *     filter chips, and a "Columns" dropdown for show/hide.
 *   - IntersectionObserver-driven load-more for infinite scroll (same
 *     API as ListPage — `hasMore` / `loadingMore` / `onLoadMore`).
 *
 * What DataTable deliberately does NOT do:
 *
 *   - **Client-side click-header sorting** over the rows currently
 *     loaded into the table. This is handy for operator triage, but
 *     it still operates on the loaded slice only — infinite-scroll
 *     pages are not re-queried with a server-side sort key.
 *   - **No per-column free-text filter popovers.** Same lie: a contains-
 *     match on loaded rows hides the user's data without telling them.
 *     Structured filters (enum, time bucket) belong in the toolbar
 *     `filters` slot, where each page pushes them as real query params.
 */
export interface DataTableProps<T> {
  /** Page title — usually omitted for list pages where AppBreadcrumb
   *  already names the route at the top of the shell. Detail/sub-views
   *  that need a richer label (entity name) still pass it. */
  title?: string;
  /** Brief one-liner under the title — kept even when title is hidden
   *  so list pages can publish a description. */
  subtitle?: ReactNode;

  /** Primary "create" button. Both must be set to render. */
  createLabel?: string;
  onCreate?: () => void;
  /** Actions rendered at the right end of the toolbar, immediately before
   * search and the Columns menu. Use for actions that operate on this list. */
  toolbarTrailingActions?: ReactNode;
  headerActions?: ReactNode;

  /** Server-side search input rendered in the toolbar. */
  searchPlaceholder?: string;
  searchValue?: string;
  onSearchChange?: (v: string) => void;

  /** Page-specific filter slot — structured chips (status enum,
   *  created-at bucket, agent dropdown). Pages own these and wire them
   *  to real server query params, so the UI doesn't promise filtering
   *  it can't deliver. */
  filters?: ReactNode;

  /** TanStack column definitions. Each column should set `id` (or
   *  derive from `accessorKey`) so column visibility can key by it.
   *  Use `enableHiding: false` to pin a column visible. */
  columns: ColumnDef<T, unknown>[];
  /** Visibility applied only before a user has saved a preference for this
   * route. This lets list pages add useful, opt-in columns without changing
   * the established default table density for existing users. */
  initialColumnVisibility?: VisibilityState;
  data: T[];
  getRowId: (item: T) => string;

  loading?: boolean;
  emptyTitle?: string;
  emptySubtitle?: ReactNode;
  emptyAction?: ReactNode;
  emptyKind?: EmptyStateKind;
  emptyIcon?: ReactNode;

  onRowClick?: (item: T) => void;

  /** Optional controlled row selection. Resource pages own the actions. */
  selection?: {
    selectedIds: Set<string>;
    onChange: (ids: Set<string>) => void;
    actions: (selected: T[]) => ReactNode;
  };

  /** Infinite-scroll mode — paired with `useInfiniteApiQuery`. */
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;

  children?: ReactNode;
}

export function DataTable<T>({
  title,
  subtitle,
  createLabel,
  onCreate,
  toolbarTrailingActions,
  headerActions,
  searchPlaceholder,
  searchValue,
  onSearchChange,
  filters,
  columns,
  initialColumnVisibility,
  data,
  getRowId,
  loading,
  emptyTitle = "Nothing here yet",
  emptySubtitle,
  emptyAction,
  emptyKind,
  emptyIcon,
  onRowClick,
  selection,
  hasMore,
  onLoadMore,
  loadingMore,
  children,
}: DataTableProps<T>) {
  const outletContext = useOutletContext<AppOutletContext | undefined>();
  const pageBottomSlot = outletContext?.pageBottomSlot;
  const [scrollRail, setScrollRail] = useState({ left: 0, width: 0, contentWidth: 0, visible: false });
  // Column visibility persists per route in localStorage — toggling
  // Columns on /agents doesn't leak to /sessions, but coming back to
  // /agents restores the user's last choice. Auto-keyed by pathname
  // so callers don't need to pass anything; lift to a `tableId` prop
  // if a page ever stacks two DataTables.
  const { pathname } = useLocation();
  const storageKey = `dt-cols:${pathname}`;
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(
    () => {
      try {
        const raw = localStorage.getItem(storageKey);
        // Merge rather than replace so newly introduced opt-in columns stay
        // hidden even for users whose older saved preference predates them.
        return raw
          ? { ...(initialColumnVisibility ?? {}), ...(JSON.parse(raw) as VisibilityState) }
          : (initialColumnVisibility ?? {});
      } catch {
        return initialColumnVisibility ?? {};
      }
    },
  );
  const sortingKey = `dt-sort:${pathname}`;
  const [sorting, setSorting] = useState<SortingState>(() => {
    try {
      const raw = localStorage.getItem(sortingKey);
      return raw ? (JSON.parse(raw) as SortingState) : [];
    } catch {
      return [];
    }
  });
  const sizingKey = `dt-sizes:${pathname}`;
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(sizingKey) ?? "{}") as Record<string, unknown>;
      return Object.entries(saved).reduce<ColumnSizingState>((valid, [id, size]) => {
        if (typeof size === "number" && Number.isFinite(size) && size >= 56 && size <= 2000) valid[id] = size;
        return valid;
      }, {});
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(columnVisibility));
    } catch {
      // localStorage unavailable (private mode / quota) — silently skip;
      // visibility just won't persist this session.
    }
  }, [storageKey, columnVisibility]);
  useEffect(() => {
    try {
      localStorage.setItem(sortingKey, JSON.stringify(sorting));
    } catch {
      // Sorting persistence is a convenience only.
    }
  }, [sortingKey, sorting]);
  useEffect(() => {
    try {
      localStorage.setItem(sizingKey, JSON.stringify(columnSizing));
    } catch {
      // Column widths still work when localStorage is unavailable.
    }
  }, [sizingKey, columnSizing]);

  const selectionColumn: ColumnDef<T, unknown> | undefined = selection ? {
    id: "select",
    header: () => {
      const allSelected = data.length > 0 && data.every((row) => selection.selectedIds.has(getRowId(row)));
      return <input aria-label="Select all rows" type="checkbox" checked={allSelected} onClick={(e) => e.stopPropagation()} onChange={(e) => selection.onChange(e.target.checked ? new Set(data.map(getRowId)) : new Set())} />;
    },
    cell: ({ row }) => {
      const id = getRowId(row.original);
      return <input aria-label={`Select ${id}`} type="checkbox" checked={selection.selectedIds.has(id)} onClick={(e) => e.stopPropagation()} onChange={(e) => { const next = new Set(selection.selectedIds); e.target.checked ? next.add(id) : next.delete(id); selection.onChange(next); }} />;
    },
    enableHiding: false,
    enableResizing: false,
    size: 40,
    minSize: 40,
  } : undefined;
  const table = useReactTable({
    data,
    columns: selectionColumn ? [selectionColumn, ...columns] : columns,
    state: { columnVisibility, sorting, columnSizing },
    onColumnVisibilityChange: setColumnVisibility,
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    columnResizeMode: "onChange",
    defaultColumn: { minSize: 56, maxSize: 2000 },
    getRowId: (row) => getRowId(row),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const showCreate = !!onCreate && !!createLabel;
  const selectedItems = selection ? data.filter((item) => selection.selectedIds.has(getRowId(item))) : [];

  // Single-row toolbar: [+ New X] on far left, page-specific filter
  // chips next, then a flex spacer pushes [search] + [Columns] to the
  // far right. Matches the LangSmith / Linear / Vercel pattern of one
  // continuous action row above the table (no separate top-right
  // "actions" zone). When there's no createCTA and no filters, the
  // search box still right-aligns via `ml-auto`.
  const toolbar = (
    <>
      {headerActions}
      {selection && selectedItems.length > 0 && <><span className="text-sm text-fg-muted">{selectedItems.length} selected</span>{selection.actions(selectedItems)}</>}
      {showCreate && <Button onClick={onCreate}>{createLabel}</Button>}
      {filters}
      <div className="flex-1" />
      {onSearchChange && (
        <InputGroup className="w-full sm:w-64 shrink-0">
          <InputGroupAddon>
            <SearchIcon className="size-3.5 opacity-50" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={searchValue ?? ""}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder ?? "Search..."}
            autoComplete="off"
            name="oma-list-search"
          />
        </InputGroup>
      )}
      {toolbarTrailingActions}
      <ColumnVisibilityMenu table={table} />
    </>
  );

  const filteredRows = table.getRowModel().rows;
  const isEmpty = !loading && filteredRows.length === 0;
  const visibleColumns = table.getAllColumns().filter((c) => c.getIsVisible());
  const visibleColumnCount = visibleColumns.length;
  const visibleColumnsMinWidth = visibleColumns.reduce((width, column) => width + column.getSize(), 0);

  // Excel-style frozen column header: rendered as its own <table> inside
  // the PageHeader portal slot, physically OUTSIDE the scroll container.
  // Body table below shares the same colgroup widths via
  // `table-layout: fixed` so columns line up perfectly across both
  // tables. TanStack drives the cell sizes via `column.getSize()`
  // (defaults to 150 per column).
  const colgroup = (
    <colgroup>
      {visibleColumns.map((col) => (
        <col key={col.id} style={{ width: `${col.getSize()}px` }} />
      ))}
    </colgroup>
  );

  const frozenHeader = !loading && !isEmpty ? (
    // Wrap the header table in an overflow-x:hidden container with a
    // stable id so the body's horizontal scroll can drive scrollLeft
    // on this element — see the useEffect below. Without this sync,
    // wide tables (many columns / long URLs) horizontal-scroll the
    // body but the header stays put → cells lose alignment.
    <div id="dt-header-scroll" className="overflow-x-hidden">
      <table className="w-full table-fixed text-fg-muted" style={{ minWidth: `${visibleColumnsMinWidth}px` }}>
        {colgroup}
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <th
                  key={header.id}
                  className="relative h-9 px-3 text-left text-xs font-medium align-middle whitespace-nowrap"
                >
                  {header.isPlaceholder ? null : (
                    header.column.getCanSort() ? (
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className="inline-flex items-center gap-1 font-medium hover:text-fg transition-colors"
                      >
                        <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                        {header.column.getIsSorted() === "asc" ? (
                          <ArrowUpIcon className="size-3.5" />
                        ) : header.column.getIsSorted() === "desc" ? (
                          <ArrowDownIcon className="size-3.5" />
                        ) : (
                          <ArrowUpDownIcon className="size-3.5 opacity-50" />
                        )}
                      </button>
                    ) : (
                      <span className="font-medium">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                      </span>
                    )
                  )}
                  {header.column.getCanResize() && (
                    <div
                      role="separator"
                      aria-label={`Resize ${typeof header.column.columnDef.header === "string" ? header.column.columnDef.header : header.column.id} column`}
                      aria-orientation="vertical"
                      aria-valuenow={header.column.getSize()}
                      aria-valuemin={56}
                      aria-valuemax={2000}
                      tabIndex={0}
                      onMouseDown={header.getResizeHandler()}
                      onTouchStart={header.getResizeHandler()}
                      onDoubleClick={() => header.column.resetSize()}
                      onKeyDown={(event) => {
                        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                          event.preventDefault();
                          table.setColumnSizing((current) => ({
                            ...current,
                            [header.column.id]: Math.max(56, Math.min(2000, header.column.getSize() + (event.key === "ArrowRight" ? 20 : -20))),
                          }));
                        }
                      }}
                      className="absolute right-0 top-1 bottom-1 z-10 w-2 cursor-col-resize touch-none select-none rounded-sm border-r-2 border-border-strong/50 hover:border-brand focus-visible:border-brand focus-visible:outline-none"
                    />
                  )}
                </th>
              ))}
            </tr>
          ))}
        </thead>
      </table>
    </div>
  ) : undefined;

  // Keep a compact horizontal scrollbar pinned to the app viewport so it
  // remains reachable while the page vertically loads more rows. It mirrors
  // the table body; the frozen header follows the same scroll position.
  useEffect(() => {
    const body = document.getElementById("dt-body-scroll");
    const header = document.getElementById("dt-header-scroll");
    const table = body?.querySelector("table");
    if (!body) {
      setScrollRail((current) => current.visible ? { ...current, visible: false } : current);
      return;
    }

    const updateRail = () => {
      const slotRect = pageBottomSlot?.getBoundingClientRect();
      const bodyRect = body.getBoundingClientRect();
      const next = {
        left: slotRect ? bodyRect.left - slotRect.left : 0,
        width: body.clientWidth,
        contentWidth: body.scrollWidth,
        visible: !!pageBottomSlot && body.scrollWidth > body.clientWidth,
      };
      setScrollRail((current) => current.left === next.left
        && current.width === next.width
        && current.contentWidth === next.contentWidth
        && current.visible === next.visible
        ? current
        : next);
      const rail = pageBottomSlot?.querySelector<HTMLElement>("#dt-horizontal-scroll");
      if (rail && rail.scrollLeft !== body.scrollLeft) rail.scrollLeft = body.scrollLeft;
    };
    const onBodyScroll = () => {
      if (header && header.scrollLeft !== body.scrollLeft) header.scrollLeft = body.scrollLeft;
      const rail = pageBottomSlot?.querySelector<HTMLElement>("#dt-horizontal-scroll");
      if (rail && rail.scrollLeft !== body.scrollLeft) rail.scrollLeft = body.scrollLeft;
    };
    const onRailScroll = () => {
      const rail = pageBottomSlot?.querySelector<HTMLElement>("#dt-horizontal-scroll");
      if (rail && body.scrollLeft !== rail.scrollLeft) body.scrollLeft = rail.scrollLeft;
    };
    updateRail();
    body.addEventListener("scroll", onBodyScroll, { passive: true });
    const rail = pageBottomSlot?.querySelector<HTMLElement>("#dt-horizontal-scroll");
    rail?.addEventListener("scroll", onRailScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateRail);
    observer?.observe(body);
    if (table) observer?.observe(table);
    if (pageBottomSlot) observer?.observe(pageBottomSlot);
    window.addEventListener("resize", updateRail);
    return () => {
      body.removeEventListener("scroll", onBodyScroll);
      rail?.removeEventListener("scroll", onRailScroll);
      observer?.disconnect();
      window.removeEventListener("resize", updateRail);
    };
  }, [loading, isEmpty, pageBottomSlot, visibleColumnsMinWidth, data.length, scrollRail.visible]);

  return (
    <>
      <PageHeader
        toolbar={toolbar}
        tableHeader={frozenHeader}
      />

      {loading ? (
        <SkeletonRows colSpan={visibleColumnCount} />
      ) : isEmpty ? (
        <div className="pl-3 pr-4 py-4">
          <EmptyState
            title={emptyTitle}
            body={emptySubtitle}
            action={emptyAction}
            kind={emptyKind}
            icon={emptyIcon}
            size="lg"
          />
        </div>
      ) : (
        <div id="dt-body-scroll" className={cn("pl-3 pr-4 overflow-x-auto", scrollRail.visible ? "pb-10" : "pb-4")}>
          {/* Body sits flush against the frozen header in the slot —
              no extra top padding so the gap between header and first
              row is only the row pill's own `border-spacing-y-1.5`
              (6 px). overflow-x-auto lets wide tables scroll
              horizontally; the useEffect above mirrors scrollLeft to
              the frozen header so column alignment is preserved. */}
          <table className="w-full table-fixed border-separate border-spacing-y-1.5" style={{ minWidth: `${visibleColumnsMinWidth}px` }}>
            {colgroup}
            <tbody>
              {filteredRows.map((row) => {
                const cells = row.getVisibleCells();
                return (
                  <tr
                    key={row.id}
                    onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                    className={cn(
                      "bg-bg-surface/60 hover:bg-bg-surface transition-colors",
                      "[&>td]:bg-transparent [&>td]:px-3 [&>td]:py-2 [&>td]:align-middle [&>td]:text-sm",
                      "[&>td:first-child]:rounded-l-lg",
                      "[&>td:last-child]:rounded-r-lg",
                      onRowClick && "cursor-pointer",
                    )}
                  >
                    {cells.map((cell) => (
                      <td key={cell.id} className="truncate">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {onLoadMore && hasMore && (
                <LoadMoreRow
                  colSpan={visibleColumnCount}
                  loading={!!loadingMore}
                  onLoadMore={onLoadMore}
                />
              )}
            </tbody>
          </table>
        </div>
      )}

      {scrollRail.visible && pageBottomSlot && createPortal(
        <div
          className="pointer-events-auto absolute bottom-0 rounded-t border border-border/70 bg-bg pb-1 pt-1 shadow-lg"
          style={{ left: `${scrollRail.left}px`, width: `${scrollRail.width}px` }}
        >
          <div
            id="dt-horizontal-scroll"
            role="region"
            aria-label="Scroll table horizontally"
            tabIndex={0}
            className="h-3 overflow-x-auto overflow-y-hidden"
          >
            <div aria-hidden="true" style={{ width: `${scrollRail.contentWidth}px`, height: "1px" }} />
          </div>
        </div>,
        pageBottomSlot,
      )}

      {children}
    </>
  );
}

/** Right-pinned "Columns" toggle in the toolbar — shadcn dropdown
 *  with one checkbox per non-required column. Required columns
 *  (id, name) typically set `enableHiding: false` on their def. */
function ColumnVisibilityMenu<T>({ table }: { table: TanstackTable<T> }) {
  const hideableColumns = table.getAllColumns().filter((c) => c.getCanHide());
  if (hideableColumns.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="ml-auto shrink-0">
          <SettingsIcon className="size-3.5" />
          Columns
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-fg-subtle font-medium">
          Visible columns
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {hideableColumns.map((column) => (
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={column.getIsVisible()}
            onCheckedChange={(value) => column.toggleVisibility(!!value)}
            // Keep menu open while toggling several columns in a row.
            onSelect={(e) => e.preventDefault()}
            className="capitalize"
          >
            {column.getIsVisible() ? (
              <EyeIcon className="size-3.5 opacity-60" />
            ) : (
              <EyeOffIcon className="size-3.5 opacity-60" />
            )}
            {String(column.id)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Skeleton state — matches the live row recipe exactly (pill-style
 *  rows on a `border-separate border-spacing-y-1.5` table) so loading
 *  → loaded has zero visual jump and no rogue table borders.
 *
 *  The earlier version reused shadcn's `<Table>` / `<TableRow>` /
 *  `<TableCell>` primitives which carry `border-b` on every row; those
 *  paint visible dark hairlines between skeleton rows that the loaded
 *  view doesn't have. Rolling the markup by hand here gives us the
 *  same `<table>` shape as the live body, just with a Skeleton inside
 *  each cell instead of a value.
 *
 *  Width distribution is identical to ListPage's skeleton so list
 *  pages on either chrome show the same loading texture. */
function SkeletonRows({ colSpan }: { colSpan: number }) {
  const cols = colSpan || 4;
  return (
    <div className="pl-3 pr-4 pb-4">
      <table className="w-full table-fixed border-separate border-spacing-y-1.5">
        <tbody>
          {Array.from({ length: 10 }).map((_, rowIdx) => (
            <tr
              key={`sk-${rowIdx}`}
              className={cn(
                "bg-bg-surface/60",
                "[&>td]:bg-transparent [&>td]:px-3 [&>td]:py-2 [&>td]:align-middle",
                "[&>td:first-child]:rounded-l-lg",
                "[&>td:last-child]:rounded-r-lg",
              )}
            >
              {Array.from({ length: cols }).map((_, colIdx) => {
                const widthClass = (() => {
                  if (colIdx === 0) return rowIdx % 2 === 0 ? "w-[55%]" : "w-[42%]";
                  if (colIdx === cols - 1)
                    return rowIdx % 2 === 0 ? "w-[38%]" : "w-[48%]";
                  return rowIdx % 3 === 0 ? "w-[85%]" : rowIdx % 3 === 1 ? "w-[72%]" : "w-[60%]";
                })();
                return (
                  <td key={colIdx}>
                    <Skeleton className={`h-3.5 ${widthClass}`} rounded="sm" />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LoadMoreRow({
  colSpan,
  loading,
  onLoadMore,
}: {
  colSpan: number;
  loading: boolean;
  onLoadMore: () => void;
}) {
  const ref = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !loading) {
          onLoadMore();
        }
      },
      { rootMargin: "400px 0px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [loading, onLoadMore]);

  return (
    <tr ref={ref}>
      <td colSpan={colSpan} className="text-center py-4 text-xs text-fg-subtle">
        {loading ? "Loading more…" : " "}
      </td>
    </tr>
  );
}

// Re-export for caller-side column definitions.
export { type ColumnDef } from "@tanstack/react-table";
