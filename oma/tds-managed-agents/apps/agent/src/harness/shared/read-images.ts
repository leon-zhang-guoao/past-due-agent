import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import type { ContentBlock, SessionEvent } from "@open-managed-agents/shared";

const IMAGE_EXTENSIONS: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
};

export const MAX_READ_IMAGE_BYTES = 1024 * 1024;
export const MAX_READ_IMAGE_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_PROMPT_IMAGES = 4;

export function readImageMediaType(path: string): string | undefined {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return Object.hasOwn(IMAGE_EXTENSIONS, extension) ? IMAGE_EXTENSIONS[extension] : undefined;
}

export function matchesImageSignature(data: string, mediaType: string): boolean {
  try {
    const header = atob(data.slice(0, 16));
    switch (mediaType) {
      case "image/png": return header.startsWith("\x89PNG\r\n\x1a\n");
      case "image/jpeg": return header.startsWith("\xff\xd8\xff");
      case "image/gif": return header.startsWith("GIF87a") || header.startsWith("GIF89a");
      case "image/webp": return header.startsWith("RIFF") && header.slice(8) === "WEBP";
      default: return false;
    }
  } catch {
    return false;
  }
}

export function isBase64Image(value: unknown): value is {
  type: "image";
  source: { type: "base64"; media_type: string; data: string };
} {
  if (!value || typeof value !== "object") return false;
  const block = value as { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } };
  return block.type === "image" && block.source?.type === "base64"
    && typeof block.source.media_type === "string" && typeof block.source.data === "string";
}

export function isReadTool(name: string): boolean {
  return name === "read" || name === "read_file";
}

function legacyImageText(text: string, mediaType: string): boolean {
  const candidate = text.trim();
  if (matchesImageSignature(candidate, mediaType)) return /^[A-Za-z0-9+/]+={0,2}$/.test(candidate);
  if (!candidate.startsWith("{")) return false;
  try {
    const decoded: unknown = JSON.parse(candidate);
    return isBase64Image(decoded) && matchesImageSignature(decoded.source.data, mediaType);
  } catch {
    return false;
  }
}

/** Project old read images as short results. Preserve the durable event and its call ID. */
export function omitHistoricalReadImages(events: SessionEvent[]): SessionEvent[] {
  const reads = new Map<string, { path: string; mediaType: string }>();
  return events.map((event) => {
    if (event.type === "agent.tool_use" && isReadTool(event.name)) {
      const path = event.input?.file_path;
      const mediaType = typeof path === "string" ? readImageMediaType(path) : undefined;
      if (typeof path === "string" && mediaType) reads.set(event.id, { path, mediaType });
    }
    if (event.type !== "agent.tool_result") return event;
    const read = reads.get(event.tool_use_id);
    if (!read) return event;

    const placeholder = `[Image previously read from ${JSON.stringify(read.path)}. Read it again to inspect it.]`;
    const content = event.content;
    if (typeof content === "string") {
      return legacyImageText(content, read.mediaType) ? { ...event, content: placeholder } : event;
    }
    const blocks = content.map((block): ContentBlock =>
      block.type === "image" || (block.type === "text" && legacyImageText(block.text, read.mediaType))
        ? { type: "text", text: placeholder }
        : block);
    return blocks.some((block, index) => block !== content[index]) ? { ...event, content: blocks } : event;
  });
}

/** Keep the newest read images within the live request budget, including within a long turn. */
const readImageBudget: LanguageModelMiddleware = {
  specificationVersion: "v3",
  async transformParams({ params, model }) {
    // The Chat Completions adapter JSON-stringifies tool content. Keep the
    // paired result as a short message when native tool images cannot be sent.
    const supportsToolImages = model.provider !== "openai.chat";
    let remainingImages = MAX_PROMPT_IMAGES;
    let remainingBytes = MAX_PROMPT_IMAGES * MAX_READ_IMAGE_BYTES;
    const prompt = params.prompt.slice();
    for (let index = prompt.length - 1; index >= 0; index--) {
      const message = prompt[index]!;
      if (message.role !== "tool") continue;
      const content = message.content.slice();
      for (let partIndex = content.length - 1; partIndex >= 0; partIndex--) {
        const part = content[partIndex]!;
        if (part.type !== "tool-result" || !isReadTool(part.toolName) || part.output.type !== "content") continue;
        const value = part.output.value.slice();
        for (let itemIndex = value.length - 1; itemIndex >= 0; itemIndex--) {
          const item = value[itemIndex]!;
          if (item.type !== "image-data") continue;
          const bytes = Math.ceil(item.data.length * 3 / 4) - (item.data.endsWith("==") ? 2 : item.data.endsWith("=") ? 1 : 0);
          if (supportsToolImages && remainingImages > 0 && bytes <= MAX_READ_IMAGE_BYTES && bytes <= remainingBytes) {
            remainingImages--;
            remainingBytes -= bytes;
          } else {
            value[itemIndex] = {
              type: "text",
              text: supportsToolImages
                ? "[Image omitted from this request to fit the image budget. Read it again to inspect it.]"
                : "[This model connection cannot receive images from the read tool. Use a model connection with vision tool support.]",
            };
          }
        }
        content[partIndex] = { ...part, output: { ...part.output, value } };
      }
      prompt[index] = { ...message, content };
    }
    return { ...params, prompt };
  },
};

export function withReadImageBudget(model: LanguageModel): LanguageModel {
  return typeof model !== "string" && model.specificationVersion === "v3"
    ? wrapLanguageModel({ model, middleware: readImageBudget })
    : model;
}
