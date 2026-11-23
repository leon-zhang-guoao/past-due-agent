import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { VaultDetail } from "./VaultDetail";

const api = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({ getActiveTenantId: () => "tenant-1", useApi: () => ({ api }) }));
vi.mock("../hooks/useResourcePermissions", () => ({
  useResourcePermissions: () => ({ canUpdate: () => true, canDelete: () => true }),
}));

it("shows the stored OAuth expiry in the list and edit dialog, and handles missing expiry", async () => {
  const expiresAt = "2020-01-01T12:00:00.000Z";
  const credential = {
    id: "cred-1", vault_id: "vault-1", display_name: "Metabase",
    created_at: "2020-01-01T11:00:00.000Z",
    auth: { type: "mcp_oauth", mcp_server_url: "https://metabase.test/api/metabase-mcp", expires_at: expiresAt },
  };
  api.mockImplementation(async (path: string) => {
    if (path === "/v1/vaults/vault-1") {
      return { id: "vault-1", name: "Test Vault", created_at: credential.created_at };
    }
    if (path === "/v1/vaults/vault-1/credentials") {
      return { data: [credential, {
        ...credential, id: "cred-2", display_name: "Legacy OAuth",
        auth: { type: "mcp_oauth" },
      }] };
    }
    throw new Error(`Unexpected API path ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/vaults/vault-1"]}>
        <Routes><Route path="/vaults/:id" element={<VaultDetail />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const row = await screen.findByRole("row", { name: /Metabase/i });
  expect(within(row).getByText(/expired/i)).toHaveAttribute("datetime", expiresAt);
  expect(within(screen.getByRole("row", { name: /Legacy OAuth/ })).getByText("Unknown")).toBeVisible();
  await userEvent.click(within(row).getByRole("button", { name: "Update" }));
  const dialog = screen.getByRole("dialog", { name: "Update credential" });
  expect(within(dialog).getByText(/expired/i)).toHaveAttribute("datetime", expiresAt);
});
