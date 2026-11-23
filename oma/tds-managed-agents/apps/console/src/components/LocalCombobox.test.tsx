import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LocalCombobox } from "./LocalCombobox";

describe("LocalCombobox", () => {
  it("keeps registry options from shrinking inside a height-limited popover", async () => {
    render(
      <LocalCombobox
        value=""
        onChange={() => undefined}
        options={Array.from({ length: 20 }, (_, index) => ({ id: `server-${index}`, name: `Server ${index}` }))}
        getKey={(item) => item.id}
        renderItem={(item) => <div><div>{item.name}</div><div>https://example.test/{item.id}</div></div>}
        maxHeight="18rem"
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Toggle options" }));
    const options = await screen.findAllByRole("button");
    expect(options).toHaveLength(21); // 20 rows plus the input's toggle button
    expect(options.slice(0, 20).every((option) => option.className.split(" ").includes("shrink-0"))).toBe(true);
  });
});
