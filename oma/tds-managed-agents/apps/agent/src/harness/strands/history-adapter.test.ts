import { describe, expect, it } from "vitest";
import type { UserMessageEvent } from "@open-managed-agents/shared";
import { StrandsHistoryAdapter } from "./history-adapter";

describe("StrandsHistoryAdapter", () => {
  it("keeps file references visible in the current turn and replayed history", () => {
    const event: UserMessageEvent = {
      type: "user.message",
      id: "message-1",
      content: [
        { type: "text", text: "Analyze the files" },
        { type: "document", title: "batch.csv", source: { type: "file", file_id: "file-batch" } },
        { type: "image", source: { type: "file", file_id: "file-photo" } },
      ],
    };

    const current = StrandsHistoryAdapter.toInvokeArgs(event);
    const replayed = StrandsHistoryAdapter.toMessages([event])[0]?.content;
    const text = (blocks: readonly unknown[] | undefined) => blocks?.map((block) =>
      (block as { text?: string }).text);

    expect(text(current)).toEqual([
      "Analyze the files",
      "[document attachment: file file-batch (batch.csv)]",
      "[image attachment: file file-photo]",
    ]);
    expect(text(replayed)).toEqual(text(current));
  });
});
