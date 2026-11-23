import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { SessionOutputPreview } from "../src/lib/session-output-preview.js";

describe("SessionOutputPreview", () => {
  afterEach(() => vi.useRealTimers());

  it("stops serving a grant after its five-minute lifetime", async () => {
    vi.useFakeTimers();
    const bytes = Buffer.from("<!doctype html><h1>Preview</h1>");
    const preview = new SessionOutputPreview("https://oma.example.com");
    const grant = await preview.mint({
      artifact: {
        id: `artifact-${"a".repeat(64)}`,
        filename: "index.html",
        relative_path: "index.html",
        size_bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sandbox_generation: 1,
        collection_status: "complete",
      },
      bytes,
    });
    expect("error" in grant).toBe(false);
    if ("error" in grant) return;

    expect((await preview.dispatch(new Request(grant.url))).status).toBe(200);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
    expect((await preview.dispatch(new Request(grant.url))).status).toBe(404);
  });

  it("opens the declared Bundle HTML entry and rejects a missing declaration", async () => {
    const bytes = zipSync({
      "index.html": strToU8("<h1>Fallback</h1>"),
      "web/main.html": strToU8("<h1>Declared entry</h1>"),
    });
    const preview = new SessionOutputPreview("https://oma.example.com");
    const artifact = {
      id: `artifact-${"b".repeat(64)}`,
      filename: "site.zip",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bundle: { members: [{ path: "index.html", size_bytes: 18 }, { path: "web/main.html", size_bytes: 23 }], entry_path: "web/main.html" },
    };

    const grant = await preview.mint({ artifact, bytes });
    expect("error" in grant).toBe(false);
    if ("error" in grant) return;
    const wrapper = await preview.dispatch(new Request(grant.url));
    expect(await wrapper.text()).toContain("/file/web/main.html");
    const entry = await preview.dispatch(new Request(new URL("file/web/main.html", grant.url)));
    expect(await entry.text()).toContain("Declared entry");

    const missing = await preview.mint({ artifact: { ...artifact, bundle: { ...artifact.bundle, entry_path: "missing.html" } }, bytes });
    expect(missing).toMatchObject({ error: expect.any(String), status: 422 });
  });

  it("finds the only nested index.html when a ZIP has one wrapper directory", async () => {
    const bytes = zipSync({
      "scct_package/index.html": strToU8("<!doctype html><h1>SCCT</h1>"),
      "scct_package/assets/app.js": strToU8("console.log('SCCT')"),
    });
    const preview = new SessionOutputPreview("https://oma.example.com");
    const grant = await preview.mint({
      artifact: {
        id: `artifact-${"c".repeat(64)}`,
        filename: "scct_control_tower.zip",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      bytes,
    });

    expect("error" in grant).toBe(false);
    if ("error" in grant) return;
    const wrapper = await preview.dispatch(new Request(grant.url));
    expect(await wrapper.text()).toContain("/file/scct_package/index.html");
    const entry = await preview.dispatch(new Request(new URL("file/scct_package/index.html", grant.url)));
    expect(await entry.text()).toContain("SCCT");
  });

  it("keeps preferring the root index.html when a ZIP also has a nested index", async () => {
    const bytes = zipSync({
      "index.html": strToU8("<h1>Root</h1>"),
      "scct_package/index.html": strToU8("<h1>Nested</h1>"),
    });
    const preview = new SessionOutputPreview("https://oma.example.com");
    const grant = await preview.mint({
      artifact: {
        id: `artifact-${"e".repeat(64)}`,
        filename: "site.zip",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      bytes,
    });

    expect("error" in grant).toBe(false);
    if ("error" in grant) return;
    const wrapper = await preview.dispatch(new Request(grant.url));
    expect(await wrapper.text()).toContain("/file/index.html");
  });

  it("rejects ZIPs with multiple nested index.html candidates and no declared entry", async () => {
    const bytes = zipSync({
      "first/index.html": strToU8("<h1>First</h1>"),
      "second/index.html": strToU8("<h1>Second</h1>"),
    });
    const preview = new SessionOutputPreview("https://oma.example.com");
    const result = await preview.mint({
      artifact: {
        id: `artifact-${"d".repeat(64)}`,
        filename: "ambiguous.zip",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      bytes,
    });

    expect(result).toMatchObject({ error: expect.any(String), status: 422 });
  });
});
