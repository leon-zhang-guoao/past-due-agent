import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { EnterpriseDnsSettings } from "./EnterpriseDnsSettings";

const profile = { role: "primary", deployment_id: "corp", profile_id: "corp-primary", revision: "1",
  checks: [{ hostname: "dns-health.corp.example", expected_cidrs: ["10.20.0.0/16"] }] };
function mount() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EnterpriseDnsSettings /></QueryClientProvider>);
}

describe("EnterpriseDnsSettings", () => {
  it("requires verification before activation and sends the exact verification identity", async () => {
    let state = { version: 1, enabled: true, profiles: [profile], active_profile_id: null as string | null,
      active_observation: null, last_check: null as { work_id: string; requirement: typeof profile; environment_id: string } | null,
      check: { status: "none" } };
    let verified: unknown; let activated: unknown;
    server.use(
      http.get("/v1/oma/org/sandbox-dns", () => HttpResponse.json(state)),
      http.get("/v1/environments", () => HttpResponse.json({ data: [{ id: "env-a", name: "Corporate sandbox", status: "ready", config: { type: "isolated_sandbox" } }] })),
      http.post("/v1/oma/org/sandbox-dns/verify", async ({ request }) => {
        verified = await request.json();
        state = { ...state, version: 2, last_check: { work_id: "verified-work", requirement: profile, environment_id: "env-a" }, check: { status: "pending" } };
        return HttpResponse.json(state, { status: 202 });
      }),
      http.post("/v1/oma/org/sandbox-dns/activate", async ({ request }) => {
        activated = await request.json(); state = { ...state, version: 3, active_profile_id: profile.profile_id, last_check: null, check: { status: "none" } };
        return HttpResponse.json(state);
      }),
    );
    mount(); const user = userEvent.setup();
    const confirm = await screen.findByRole("button", { name: "Confirm verified configuration as active" });
    expect(confirm).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("OpenSandbox verification Environment"), "env-a");
    await user.click(screen.getByRole("button", { name: "Verify in new sandbox" }));
    await waitFor(() => expect(verified).toEqual({ expected_version: 1, profile_id: profile.profile_id, environment_id: "env-a" }));
    expect(confirm).toBeDisabled();
    state = { ...state, check: { status: "passed" } };
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(activated).toEqual({ expected_version: 2, work_id: "verified-work" }));
    await screen.findByText(profile.profile_id, { selector: "strong" });
  });

  it("prevents activating proof while configuration edits are unsaved", async () => {
    server.use(
      http.get("/v1/oma/org/sandbox-dns", () => HttpResponse.json({ version: 2, enabled: true, profiles: [profile], active_profile_id: null,
        active_observation: null, last_check: { work_id: "work-old", requirement: profile, environment_id: "env-a" }, check: { status: "passed" } })),
      http.get("/v1/environments", () => HttpResponse.json({ data: [] })),
    );
    mount(); const user = userEvent.setup();
    const confirm = await screen.findByRole("button", { name: "Confirm verified configuration as active" });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.type(screen.getByLabelText("Configuration revision"), "2");
    expect(confirm).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save configuration" })).toBeEnabled();
  });
});
