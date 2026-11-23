import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ResourceVisibilityControl } from "./ResourceVisibilityControl";

describe("resource visibility", () => {
  it("is a display-only label; existing-resource changes live in Permissions", () => {
    render(<ResourceVisibilityControl resource={{ id: "a1", visibility: "private" }} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Private")).toHaveAttribute("title", expect.stringContaining("Settings > Permissions"));
  });
});
