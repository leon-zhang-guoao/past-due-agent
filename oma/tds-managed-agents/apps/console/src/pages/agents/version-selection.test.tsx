import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useCallback, useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { server } from "../../mocks/server";
import { AgentVersionSelector, type VersionedAgent } from "./AgentVersionSelector";
import { SkillVersionSelector } from "./SkillVersionSelector";
import { SessionAgentVersionStatus } from "../session-detail/SessionAgentVersionStatus";

function mount(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>);
  return client;
}

describe("version selection", () => {
  it("requires an explicit choice to replace a legacy floating Skill binding", async () => {
    server.use(
      http.get("/v1/skills/S", () => HttpResponse.json({ latest_version: "v4" })),
      http.get("/v1/skills/S/versions", () => HttpResponse.json({ data: [{ version: "v4" }] })),
    );
    function Harness() {
      const [version, setVersion] = useState("latest");
      return <><SkillVersionSelector skillId="S" version={version} onChange={setVersion} /><output data-testid="legacy-skill">{version}</output></>;
    }
    mount(<Harness />);
    const update = await screen.findByRole("button", { name: "Use v4" });
    expect(screen.getByTestId("legacy-skill")).toHaveTextContent("latest");
    expect(screen.getByRole("combobox", { name: "Version for S" })).toHaveValue("");
    await userEvent.click(update);
    expect(screen.getByTestId("legacy-skill")).toHaveTextContent("v4");
  });

  it("selects a concrete default Skill version and only updates an existing binding on user action", async () => {
    let latest = "v3";
    server.use(
      http.get("/v1/skills/S", () => HttpResponse.json({ latest_version: latest })),
      http.get("/v1/skills/S/versions", () => HttpResponse.json({ data: ["v1", "v2", "v3", "v4"].map((version) => ({ version })) })),
    );
    function Harness() {
      const [version, setVersion] = useState<string>();
      return <><SkillVersionSelector skillId="S" version={version} onChange={setVersion} /><output data-testid="skill">{version}</output></>;
    }
    const client = mount(<Harness />);
    await waitFor(() => expect(screen.getByTestId("skill")).toHaveTextContent("v3"));
    latest = "v4";
    await client.invalidateQueries({ queryKey: ["/v1/skills/S"] });
    expect(screen.getByTestId("skill")).toHaveTextContent("v3");
    await userEvent.click(await screen.findByRole("button", { name: "Use v4" }));
    expect(screen.getByTestId("skill")).toHaveTextContent("v4");
  });

  it("merges current and historical Agent versions and preserves the selected version on new publication", async () => {
    let latest = 2;
    server.use(
      http.get("/v1/agents/A", () => HttpResponse.json({ id: "A", name: "A", version: latest, skills: [{ skill_id: "S", version: "v2" }] })),
      http.get("/v1/agents/A/versions", () => HttpResponse.json({ data: [{ id: "A", name: "A", version: 1, skills: [{ skill_id: "S", version: "v3" }] }] })),
    );
    function Harness() {
      const [agent, setAgent] = useState<VersionedAgent>();
      const select = useCallback((value: VersionedAgent) => setAgent(value), []);
      return <><AgentVersionSelector agentId="A" version={agent?.version} onSelect={select} /><output data-testid="agent">{agent?.version}</output></>;
    }
    const client = mount(<Harness />);
    await waitFor(() => expect(screen.getByTestId("agent")).toHaveTextContent("2"));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Agent version" }), "1");
    expect(screen.getByText("Skills: S · v3")).toBeInTheDocument();
    latest = 3;
    await client.invalidateQueries({ queryKey: ["/v1/agents/A"] });
    expect(screen.getByTestId("agent")).toHaveTextContent("1");
  });

  it("passively links to a new session without prompting or changing the bound version", async () => {
    server.use(http.get("/v1/agents/A", () => HttpResponse.json({ version: 3 })));
    mount(<SessionAgentVersionStatus agentId="A" boundVersion={1} />);
    expect(await screen.findByRole("link", { name: "New version v3 available" })).toHaveAttribute("href", "/sessions?new=1&agent_id=A&agent_version=3");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
