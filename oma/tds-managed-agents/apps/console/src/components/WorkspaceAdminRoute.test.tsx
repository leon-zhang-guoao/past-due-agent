import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { server } from "../mocks/server";
import { WorkspaceAdminRoute } from "./WorkspaceAdminRoute";

describe("<WorkspaceAdminRoute />", () => {
  it("does not mount an administrator page for a member", async () => {
    const ProtectedPage = vi.fn(() => <p>protected page</p>);
    server.use(http.get("/v1/oma/access/self", () => HttpResponse.json({
      mode: "enforce", role: "member", principal: { type: "user", id: "member-1" },
    })));

    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WorkspaceAdminRoute><ProtectedPage /></WorkspaceAdminRoute>
    </QueryClientProvider>);

    await waitFor(() => expect(screen.getByText("Access restricted")).toBeInTheDocument());
    expect(ProtectedPage).not.toHaveBeenCalled();
  });
});
