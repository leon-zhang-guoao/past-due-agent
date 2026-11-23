import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActionPanel } from "./ActionPanel";
import { createActionRendererRegistry } from "./action-renderers";

describe("<ActionPanel />", () => {
  it("submits a structured renderer value without showing the legacy result textarea", async () => {
    const onDecision = vi.fn().mockResolvedValue(undefined);
    const registry = createActionRendererRegistry([{
      id: "test.form",
      version: "1.0.0",
      renderForm: (_spec, context) => <input aria-label="Decision note" onChange={(event) => context.onChange({ note: event.target.value })} />,
    }]);
    render(<ActionPanel
      action={{
        id: "custom-1",
        kind: "custom_tool_result",
        status: "awaiting",
        title: "Provide decision",
        description: "Provide the external decision.",
        decisions: [{ id: "submit", label: "Submit result", tone: "primary" }],
        renderer: { id: "test.form", version: "1.0.0", mode: "form", payload: {} },
      }}
      onDecision={onDecision}
      rendererRegistry={registry}
    />);

    expect(screen.queryByLabelText("Custom tool result")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Decision note"), "Approved");
    await userEvent.click(screen.getByRole("button", { name: "Submit result" }));

    expect(onDecision).toHaveBeenCalledWith(
      expect.objectContaining({ id: "custom-1" }),
      "submit",
      undefined,
      { note: "Approved" },
    );
  });
});
