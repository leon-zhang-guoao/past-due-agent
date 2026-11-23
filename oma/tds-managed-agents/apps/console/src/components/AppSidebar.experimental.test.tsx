import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { AppSidebar } from "./AppSidebar";
import { SidebarProvider } from "./ui/sidebar";
import { TooltipProvider } from "./ui/tooltip";

const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args), info: vi.fn(), success: vi.fn() } }));
vi.mock("./TenantSwitcher", () => ({ TenantSwitcher: () => null }));
vi.mock("./UserProfile", () => ({ UserProfile: () => null }));

describe("AppSidebar experimental navigation", () => {
  beforeEach(() => {
    toastError.mockClear();
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    server.use(
      http.get("/v1/oma/access/self", () => HttpResponse.json({ mode: "enforce", role: "owner", principal: { type: "user", id: "owner-1" } })),
      http.get("/v1/oma/workspace/experimental-features", () => HttpResponse.json({ error: "This experimental feature is not enabled for this workspace" }, { status: 403 })),
    );
  });

  it("keeps the disabled experimental entitlement lookup from alerting on the Agent list", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/agents"]}>
          <TooltipProvider><SidebarProvider><AppSidebar /></SidebarProvider></TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("link", { name: "Agents" })).toBeInTheDocument();
    await waitFor(() => expect(toastError).not.toHaveBeenCalled());
  });
});
