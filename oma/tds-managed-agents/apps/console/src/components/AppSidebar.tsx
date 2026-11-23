import type { ComponentType } from "react";
import { NavLink, useLocation } from "react-router";
import {
  AppWindow,
  Archive,
  Bot,
  Box,
  Cable,
  ChartNoAxesCombined,
  CircleDollarSign,
  ClipboardCheck,
  LayoutDashboard,
  LibraryBig,
  MessagesSquare,
  MonitorCog,
  PlayCircle,
  ServerCog,
  WebhookIcon,
  Workflow,
} from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

import { TenantSwitcher } from "./TenantSwitcher";
import { Logo } from "./Logo";
import { UserProfile } from "./UserProfile";
import {
  ApiKeysIcon,
  FilesIcon,
  GitHubIcon,
  LinearIcon,
  MemoryIcon,
  ModelCardsIcon,
  SkillsIcon,
  SlackIcon,
  VaultIcon,
} from "./icons";
import { consolePlugins } from "../plugins/registry";
import { useApiQuery } from "../lib/useApiQuery";
import { formatOmaReleaseLabel } from "../lib/release-label";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";

const releaseLabel = formatOmaReleaseLabel(import.meta.env.VITE_OMA_RELEASE_TAG);

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  end?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

/* ── Navigation groups — single source of truth for sidebar items ── */
const navGroups: NavGroup[] = [
  {
    label: "Managed Agents",
    items: [
      { to: "/", label: "Explore", icon: LayoutDashboard, end: true },
      { to: "/agents", label: "Agents", icon: Bot },
      { to: "/sessions", label: "Sessions", icon: MessagesSquare },
      { to: "/environments", label: "Environments", icon: ServerCog },
      { to: "/model-cards", label: "Model Cards", icon: ModelCardsIcon },
      { to: "/harnesses", label: "Harnesses", icon: Cable },
    ],
  },
  {
    label: "Resources",
    items: [
      { to: "/skills", label: "Skills", icon: SkillsIcon },
      { to: "/files", label: "Files", icon: FilesIcon },
      { to: "/artifacts", label: "Artifacts", icon: Archive },
      { to: "/mcp-catalog", label: "Connectors Catalog", icon: Cable },
      { to: "/memory", label: "Memory Stores", icon: MemoryIcon },
      { to: "/vaults", label: "Credential Vaults", icon: VaultIcon },
      { to: "/api-keys", label: "API Keys", icon: ApiKeysIcon },
    ],
  },
  {
    label: "Advanced",
    items: [
      { to: "/sandboxes", label: "Sandboxes", icon: Box },
      { to: "/apps", label: "Applications", icon: AppWindow },
      { to: "/runtimes", label: "Local Runtimes", icon: MonitorCog },
      { to: "/webhooks", label: "Webhooks", icon: WebhookIcon },
      { to: "/usage", label: "Usage & Cost", icon: CircleDollarSign },
    ],
  },
  {
    label: "Experimental",
    items: [
      { to: "/workflow-catalog", label: "Workflow Catalog", icon: LibraryBig },
      { to: "/workflow-runs", label: "Workflow Runs", icon: Workflow },
      { to: "/evaluation-plans", label: "Evaluation Plans", icon: ClipboardCheck },
      { to: "/evals", label: "Eval Runs", icon: ChartNoAxesCombined },
    ],
  },
  {
    label: "Integrations",
    items: [
      { to: "/integrations/linear", label: "Linear", icon: LinearIcon },
      { to: "/integrations/github", label: "GitHub", icon: GitHubIcon },
      { to: "/integrations/slack", label: "Slack", icon: SlackIcon },
      { to: "/integrations/metabase", label: "Metabase", icon: ChartNoAxesCombined },
    ],
  },
];

/** Which group labels should actually render as a SidebarGroupLabel
 *  above their items. All groups now show their label for clear
 *  visual separation between the four navigation sections. */
const LABELED_GROUPS = new Set(["Managed Agents", "Workspace", "Resources", "Advanced", "Experimental", "Integrations"]);

/**
 * Console sidebar — cloned from minimaxhub_benchmark/AppShell so the
 * brand-row recipe matches a known-good layout:
 *
 *   `<SidebarHeader className="bg-sidebar h-11 px-3 flex-row items-
 *   center gap-2">` directly hosts the brand row (no nested wrapper
 *   div). `flex-row` overrides shadcn's default `flex-col`, putting
 *   logo + name on one line aligned with the AppShell top toolbar.
 *
 *   `<Sidebar className="bg-sidebar border-0 group-data-[side=left]:
 *   border-r-0">` — bg-sidebar matches the AppShell outer wrapper so
 *   they read as one continuous stage; the border-0 + border-r-0
 *   pair strips shadcn's default right border which otherwise anti-
 *   aliases into a dark hairline against the rounded main panel.
 *
 * Layout from top to bottom:
 *
 *   1. SidebarHeader  — `[ logo ] openma` (h-11)
 *   2. TenantSwitcher — h-11, shares the brand-row recipe so it
 *                       collapses identically (icon at x=12, text
 *                       hides via group-data-[collapsible=icon]:hidden)
 *   3. SidebarContent — nav items, flat for the first 4 groups, then a
 *                       labeled `Integrations` group at the bottom
 *   4. SidebarFooter  — UserProfile (alone — tenant lives at the top now)
 */
export function AppSidebar() {
  const { canManage, authDisabled } = useWorkspaceRole();
  const { pathname } = useLocation();
  const { data: workspaceExperimentalFeatures } = useApiQuery<{ features?: string[] }>(
    "/v1/oma/workspace/experimental-features",
    undefined,
    { quiet: true },
  );
  const experimentalFeatures = new Set(workspaceExperimentalFeatures?.features ?? []);

  const groups = [
    ...navGroups.filter((group) =>
      group.label !== "Experimental" || ((canManage || authDisabled) && group.items.some((item) => experimentalFeatures.has(featureForExperimentalRoute(item.to)))),
    ).map((group) => group.label === "Experimental"
      ? { ...group, items: group.items.filter((item) => (canManage || authDisabled) && experimentalFeatures.has(featureForExperimentalRoute(item.to))) }
      : group),
    ...consolePlugins.flatMap((p) => p.navGroups ?? []),
  ];

  const adminConfigurationRoutes = new Set(["/sandboxes", "/apps", "/runtimes", "/webhooks", "/integrations/metabase"]);
  const visibleGroups = groups.map(group => ({ ...group, items: group.items.filter(item =>
    (item.to !== "/api-keys" || canManage || authDisabled)
    && (!adminConfigurationRoutes.has(item.to) || canManage || authDisabled),
  ) })).filter(group => group.items.length > 0);

  const isItemActive = (to: string, end?: boolean) => {
    if (end) return pathname === to;
    return pathname === to || pathname.startsWith(`${to}/`);
  };

  const renderItem = (item: NavItem) => {
    const active = isItemActive(item.to, item.end);
    return (
      <SidebarMenuItem key={item.to}>
        <SidebarMenuButton
          asChild
          isActive={active}
          tooltip={item.label}
          // Decoration follows selection — same principle as the filter
          // chips: inactive rows are completely transparent (no pill,
          // no hover fill), only the active route gets the
          // bg-sidebar-accent pill. The `!` overrides are necessary
          // because Tailwind v4's `data-active:` variant matches the
          // attribute regardless of value (true/false both fire), so
          // shadcn's built-in `data-active:bg-sidebar-accent` would
          // otherwise paint every row.
          className={
            active
              ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
              : "!bg-transparent hover:!bg-transparent !text-sidebar-foreground hover:!text-sidebar-foreground"
          }
        >
          <NavLink to={item.to} end={item.end}>
            <item.icon className="size-4 opacity-80" />
            <span>{item.label}</span>
          </NavLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  // Split groups into the flat prefix (rendered as one SidebarMenu,
  // no group containers/labels) and the labeled tail (each rendered as
  // its own SidebarGroup with a SidebarGroupLabel). Today there's only
  // one labeled group ("Integrations"); the structure still handles N.
  const flatGroups = visibleGroups.filter((g) => !LABELED_GROUPS.has(g.label));
  const labeledGroups = visibleGroups.filter((g) => LABELED_GROUPS.has(g.label));

  return (
    <Sidebar
      collapsible="icon"
      className="bg-sidebar border-0 group-data-[side=left]:border-r-0"
    >
        <SidebarHeader className="bg-sidebar h-11 px-3 flex-row items-center gap-2">
          <Logo size="sm" />
          <span className="font-mono font-bold text-base text-brand group-data-[collapsible=icon]:hidden">Open MA <span className="text-xs font-medium text-fg-muted">{releaseLabel}</span></span>
        </SidebarHeader>

      {/* Tenant sits between brand row and nav content — same h-11 px-3
          recipe as the brand row so the collapse animation pins its
          icon at the same x=12 axis as the openma logo above. `mt-2`
          drops it 8 px below the brand row so its vertical center
          aligns with the toolbar chips on the right (PageHeader's
          py-3 pushes them down by the same amount). */}
      <div className="mt-2">
        <TenantSwitcher />
      </div>

      <SidebarContent className="bg-sidebar [&::-webkit-scrollbar]:hidden [scrollbar-width:none]">
        {/* Both sections live in a SidebarGroup so they share the same
            `p-2` indentation — without it the flat group's icons sit
            8px further left than the Integrations icons below, which
            reads as misaligned. The top group collapses the 4 source
            navGroups (Overview / Managed Agents / Infrastructure /
            Configuration) under a single 'Managed Agents' label per
            user request — 'just add one title' rather than restoring
            every original group header. */}
        {flatGroups.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel>Managed Agents</SidebarGroupLabel>
            <SidebarMenu>
              {flatGroups.flatMap((g) => g.items).map(renderItem)}
            </SidebarMenu>
          </SidebarGroup>
        )}
        {labeledGroups.map((g) => (
          <SidebarGroup key={g.label}>
            <SidebarGroupLabel>{g.label}</SidebarGroupLabel>
            <SidebarMenu>{g.items.filter((item) => item.to !== "/api-keys" || canManage).map(renderItem)}</SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter className="bg-sidebar p-0">
        <SidebarMenu className="p-2 pb-1">
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              tooltip="Showcase"
              className="!bg-transparent hover:!bg-sidebar-accent !text-sidebar-foreground hover:!text-sidebar-foreground"
            >
              <a href="/showcase/" target="_blank" rel="noopener noreferrer">
                <PlayCircle className="size-4 opacity-80" />
                <span>Showcase</span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <UserProfile />
      </SidebarFooter>
    </Sidebar>
  );
}

function featureForExperimentalRoute(route: string): string {
  switch (route) {
    case "/workflow-catalog": return "workflow_catalog";
    case "/workflow-runs": return "workflow_runs";
    case "/evaluation-plans": return "evaluation_plans";
    case "/evals": return "eval_runs";
    default: return "";
  }
}
