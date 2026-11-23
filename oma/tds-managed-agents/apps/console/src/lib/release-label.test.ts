import { describe, expect, it } from "vitest";
import { formatOmaReleaseLabel } from "./release-label";

describe("formatOmaReleaseLabel", () => {
  it("shows the beta sequence from a Pilot Beta release tag", () => {
    expect(formatOmaReleaseLabel("oma-beta-v0.1.0-beta.10")).toBe("beta 10");
    expect(formatOmaReleaseLabel("oma-beta-v0.1.0-beta.11")).toBe("beta 11");
  });

  it("shows the semantic version for a GA release tag", () => {
    expect(formatOmaReleaseLabel("oma-ga-v1.0.0")).toBe("GA 1.0.0");
  });

  it("keeps the current label for missing or unrecognized tags", () => {
    expect(formatOmaReleaseLabel(undefined)).toBe("beta 1.0");
    expect(formatOmaReleaseLabel("oma-beta-latest")).toBe("beta 1.0");
  });
});
