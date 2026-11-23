import { NavLink } from "react-router";
import { ArrowLeftIcon, BellIcon, FileTextIcon, LibraryBigIcon, ShieldCheckIcon, UsersIcon } from "lucide-react";
import { Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { useApiQuery } from "../lib/useApiQuery";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";

export function WorkspaceSettingsSidebar() {
  const { canManage, authDisabled, data: workspaceAccess } = useWorkspaceRole();
  const authInfo = useApiQuery<{ features?: string[] }>("/auth-info");
  const membershipManagement = authInfo.data?.features?.includes("membership-management") ?? false;
  const items = [
    ...(membershipManagement ? [{ to: "/workspace/settings/members", label: "Members", Icon: UsersIcon }] : []),
    ...((canManage || authDisabled) ? [
      { to: "/workspace/settings/permissions", label: "Permissions", Icon: ShieldCheckIcon },
      { to: "/workspace/settings/paperless-connections", label: "Paperless Connections", Icon: LibraryBigIcon },
      { to: "/workspace/settings/ask-oma", label: "Ask OMA", Icon: FileTextIcon },
      { to: "/workspace/settings/notifications", label: "Notifications", Icon: BellIcon },
      ...(workspaceAccess?.mode !== "enforce" ? [{ to: "/workspace/settings/access", label: "Access Migration", Icon: ShieldCheckIcon }] : []),
    ] : []),
  ];

  return (
    <Sidebar collapsible="icon" className="bg-sidebar border-0 group-data-[side=left]:border-r-0">
      <SidebarHeader className="bg-sidebar h-11 px-3 flex-row items-center gap-2">
        <NavLink to="/" className="flex min-w-0 items-center gap-2 text-sm font-medium text-sidebar-foreground hover:text-brand">
          <ArrowLeftIcon className="size-4 shrink-0" />
          <span className="truncate group-data-[collapsible=icon]:hidden">Back to your workspace</span>
        </NavLink>
      </SidebarHeader>
      <SidebarContent className="bg-sidebar [&::-webkit-scrollbar]:hidden [scrollbar-width:none]">
        <SidebarGroup>
          <SidebarGroupLabel>Workspace Settings</SidebarGroupLabel>
          <SidebarMenu>
            {items.map(({ to, label, Icon }) => (
              <SidebarMenuItem key={to}>
                <SidebarMenuButton asChild tooltip={label}>
                  <NavLink to={to} className={({ isActive }) => isActive ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium" : "!bg-transparent hover:!bg-transparent !text-sidebar-foreground hover:!text-sidebar-foreground"}>
                    <Icon className="size-4 opacity-80" /><span>{label}</span>
                  </NavLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
