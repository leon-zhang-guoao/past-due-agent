import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { server } from "../mocks/server";
import { AskOmaSettings } from "./AskOmaSettings";

it("saves the legacy Environment as a workspace selection and can disable it", async () => {
  const path = "/v1/oma/workspace/ask-oma";
  let environmentId: string | null = "env_documents";
  let source = "legacy";
  const settings = () => HttpResponse.json({
    environment_id: environmentId,
    source,
    status: environmentId ? "ready" : "unconfigured",
    runtime_issue: null,
    environments: [{ id: "env_documents", name: "Documents" }],
  });
  server.use(
    http.get(path, settings),
    http.put(path, async ({ request }) => {
      const body = await request.json() as { environment_id: string | null };
      environmentId = body.environment_id;
      source = "workspace";
      return settings();
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><AskOmaSettings /></MemoryRouter>
    </QueryClientProvider>,
  );

  const select = await screen.findByLabelText("Document analysis Environment");
  const save = screen.getByRole("button", { name: "Save" });
  const user = userEvent.setup();
  expect(select).toHaveValue("env_documents");
  expect(save).toBeEnabled();
  await user.click(save);
  await screen.findByRole("button", { name: "Save" });
  expect(screen.queryByText(/previous deployment setting/)).not.toBeInTheDocument();
  await user.selectOptions(select, "");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Select an isolated Environment to enable/)).toBeInTheDocument();
  expect(environmentId).toBeNull();
});
