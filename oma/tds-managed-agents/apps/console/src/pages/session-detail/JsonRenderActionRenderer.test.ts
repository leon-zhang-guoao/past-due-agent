import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ActionRendererFormContext, ActionRendererSpec } from "./action-renderers";
import { isJsonRenderActionPayload, JSON_RENDER_ACTION_CAPABILITY, jsonRenderActionRenderer } from "./JsonRenderActionRenderer";

const validPayload = {
  spec: {
    root: "root",
    elements: {
      root: { type: "Stack", props: { gap: "md" }, children: ["reason"] },
      reason: {
        type: "Textarea",
        props: {
          value: { $bindState: "/form/reason" },
          placeholder: "Explain the decision",
        },
        children: [],
      },
    },
  },
  initial_state: { form: { reason: "" } },
};

describe("Json-render action adapter", () => {
  it("accepts a bounded form spec with a /form state binding", () => {
    expect(isJsonRenderActionPayload(validPayload)).toBe(true);
    expect(jsonRenderActionRenderer.canRender?.({
      ...JSON_RENDER_ACTION_CAPABILITY,
      mode: "form",
      payload: validPayload,
    })).toBe(true);
  });

  it("rejects action handlers embedded in a renderer payload", () => {
    const payload = structuredClone(validPayload);
    (payload.spec.elements.reason as Record<string, unknown>).on = { press: { action: "submit" } };

    expect(isJsonRenderActionPayload(payload)).toBe(false);
  });

  it("rejects state bindings outside the form namespace", () => {
    const payload = structuredClone(validPayload);
    payload.spec.elements.reason.props.value = { $bindState: "/session/status" };

    expect(isJsonRenderActionPayload(payload)).toBe(false);
  });

  it("renders a form spec inside every Json-render provider required by Renderer", () => {
    const onChange = vi.fn();
    const spec: ActionRendererSpec = {
      ...JSON_RENDER_ACTION_CAPABILITY,
      mode: "form",
      payload: validPayload,
    };
    const context: ActionRendererFormContext = {
      action: { id: "action-json-render" } as ActionRendererFormContext["action"],
      mode: "form",
      readOnly: false,
      value: undefined,
      onChange,
    };

    render(createElement("div", undefined, jsonRenderActionRenderer.renderForm?.(spec, context)));

    const input = screen.getByPlaceholderText("Explain the decision");
    fireEvent.change(input, { target: { value: "Validated by finance" } });
    expect(onChange).toHaveBeenLastCalledWith({ reason: "Validated by finance" });
  });
});
