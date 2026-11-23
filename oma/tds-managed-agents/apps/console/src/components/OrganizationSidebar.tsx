import { NavLink } from "react-router";
import { ArrowLeftIcon, Building2Icon, LayersIcon } from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

const items = [
  { to: "/organization", label: "Organization", icon: Building2Icon, end: true },
  { to: "/organization/workspaces", label: "Workspaces", icon: LayersIcon },
];

export function OrganizationSidebar() {
  return (
    <Sidebar
      collapsible="icon"
      className="bg-sidebar border-0 group-data-[side=left]:border-r-0"
    >
      <SidebarHeader className="bg-sidebar h-11 px-3 flex-row items-center gap-2">
        <NavLink
          to="/"
          className="flex min-w-0 items-center gap-2 text-sm font-medium text-sidebar-foreground hover:text-brand"
        >
          <ArrowLeftIcon className="size-4 shrink-0" />
          <span className="truncate group-data-[collapsible=icon]:hidden">
            Back to your workspace
          </span>
        </NavLink>
      </SidebarHeader>

      <SidebarContent className="bg-sidebar [&::-webkit-scrollbar]:hidden [scrollbar-width:none]">
        <SidebarGroup>
          <SidebarGroupLabel>Organization Settings</SidebarGroupLabel>
          <SidebarMenu>
            {items.map((item) => (
              <SidebarMenuItem key={item.to}>
                <SidebarMenuButton asChild tooltip={item.label}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      isActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                        : "!bg-transparent hover:!bg-transparent !text-sidebar-foreground hover:!text-sidebar-foreground"
                    }
                  >
                    <item.icon className="size-4 opacity-80" />
                    <span>{item.label}</span>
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
