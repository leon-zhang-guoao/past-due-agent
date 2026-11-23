import { describe, expect, it, vi } from "vitest";
import { deleteSessionsBatch } from "./session-deletion";

describe("deleteSessionsBatch", () => {
  it("waits for every deletion and reports partial permission failures", async () => {
    const remove = vi.fn(async (id: string) => {
      if (id === "denied") throw new Error("permission denied");
      return { type: "session_deleted", id };
    });

    await expect(deleteSessionsBatch(["deleted", "denied"], remove)).resolves.toEqual({ deleted: 1, failed: 1 });
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
