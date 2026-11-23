import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PaperlessDocumentService } from "../src/lib/paperless-document.js";
import { NodeSessionFileMounter } from "../src/lib/node-session-file-mounter.js";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store";

const original = new Uint8Array([0, 255, 42, 10]);
const archive = new Uint8Array([37, 80, 68, 70]);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const principal = { type: "user" as const, id: "allowed" };

function fixture() {
  let enabled = true;
  let credential = "fixture-token";
  let originalBytes = original;
  let sourceExists = true;
  let declaredSize = 4;
  const calls: Array<{ path: string; accept: string | null }> = [];
  const service = new PaperlessDocumentService({
    connections: { get: async (tenant: string, id: string) => tenant === "tenant-a" && id === "connection-a" ? {
      id, url: "https://paperless.example.test", enabled, health: { api_version: 10, documents: true },
      vault_id: "vault-a", credential_id: "credential-a", allowed_principals: [principal],
    } : null } as never,
    credentials: { get: async () => credential ? { auth: { type: "static_bearer", token: credential } } : null } as never,
    vaults: { list: async () => [{ id: "vault-a" }] } as never,
    allowedOrigins: ["https://paperless.example.test"],
    fetcher: async (url, init) => {
      const path = new URL(String(url)).pathname + new URL(String(url)).search;
      calls.push({ path, accept: new Headers(init?.headers).get("accept") });
      if (!sourceExists || new Headers(init?.headers).get("authorization") !== "Token fixture-token") return new Response("", { status: 403 });
      if (path.includes("download/")) return new Response(path.includes("original=true") ? originalBytes : archive);
      if (path.startsWith("/api/documents/?")) return new Response(JSON.stringify({ count: 2, next: null,
        previous: "https://paperless.example.test/api/documents/?page=1&page_size=1&text=input",
        results: [{ id: 7, title: "Input", created: "2026-11-02", modified: "2026-11-02T00:00:00Z",
          original_file_name: "input.docx", archive_file_name: "archive.pdf", __search_hit__: null,
          versions: [{ id: 12, added: "2026-11-02T00:00:00Z", version_label: null, checksum: sha(original), is_root: true }] }] }),
        { headers: { "x-api-version": "10" } });
      const body = path.includes("metadata/") ? {
        original_checksum: sha(original), archive_checksum: sha(archive), original_size: declaredSize, archive_size: 4,
        original_filename: "input.docx", archive_media_filename: "archive.pdf", original_mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", has_archive_version: true,
      } : { id: 7, versions: [{ id: 12, checksum: sha(original) }] };
      return new Response(JSON.stringify(body), { headers: { "x-api-version": "10" } });
    },
  });
  return { service, calls, disable: () => { enabled = false; }, revoke: () => { credential = ""; }, erase: () => { sourceExists = false; }, corrupt: () => { originalBytes = new Uint8Array([1, 2, 3, 4]); }, oversize: () => { declaredSize = 4 * 1024 * 1024 + 1; } };
}

describe("Paperless document binding and mount", () => {
  it("returns Paperless pagination and versioned variant details without granting a bind", async () => {
    const f = fixture();
    const page = await f.service.browse("tenant-a", principal, "connection-a", { page: 2, page_size: 1, text: "input" });
    expect(page).toMatchObject({ count: 2, next_page: null, previous_page: 1,
      results: [{ id: 7, title: "Input", versions: [{ id: 12 }] }] });
    expect(f.calls[0]?.path).toBe("/api/documents/?page=2&page_size=1&text=input");
    const detail = await f.service.detail("tenant-a", principal, "connection-a", 7, 12);
    expect(detail).toMatchObject({ document: { id: 7 }, version_id: 12,
      original: { filename: "input.docx", size_bytes: 4, checksum: sha(original), selectable: true },
      archive: { filename: "archive.pdf", size_bytes: 4, checksum: sha(archive), selectable: true } });
    await expect(f.service.resolve("tenant-a", principal, { type: "paperless_document", connection_id: "connection-a",
      document_id: 7, version_id: 12, variant: "original", expected_checksum: sha(archive) }))
      .rejects.toMatchObject({ name: "PaperlessSelectionConflict" });
    expect(f.calls.some((call) => call.path.includes("download/"))).toBe(false);
    await expect(f.service.browse("tenant-a", { type: "user", id: "other" }, "connection-a", {})).rejects.toThrow("not authorized");
  });
  it("pins the original Office bytes and refreshes the sandbox copy while rechecking source integrity", async () => {
    const f = fixture();
    const pinned = await f.service.resolve("tenant-a", principal, { type: "paperless_document", connection_id: "connection-a", document_id: 7, version_id: 12, variant: "original" });
    expect(pinned).toMatchObject({ filename: "input.docx", size_bytes: 4, checksum: sha(original), variant: "original" });
    expect(pinned.mount_path).toContain("/sandbox/session/resources/paperless/");
    const writes: Array<{ path: string; bytes: Uint8Array }> = [];
    const mounter = new NodeSessionFileMounter({ tenantId: "tenant-a", sessionId: "session-a",
      sessions: { listResources: async () => [{ id: "resource-a", type: "paperless_document", resource: pinned }] } as never,
      files: { list: async () => [], get: async () => null } as never,
      blobs: new InMemoryBlobStore(), paperlessBytes: (resource) => f.service.bytes("tenant-a", resource),
    });
    const sandbox = { getHomeDir: () => "/home/user", exec: async () => "", readFile: async () => "", writeFile: async (path: string) => path,
      writeFilesBytes: async (files: Array<{ path: string; bytes: Uint8Array }>) => { writes.push(...files); },
    } as never;
    await mounter.sync(sandbox);
    expect(writes).toEqual([{ path: "/home/user/session/resources/paperless/connection-a/7/12/original/input.docx", bytes: original }]);
    expect(mounter.attachmentManifest()).toEqual([{ fileId: "resource-a", path: writes[0]!.path, mediaType: pinned.media_type }]);
    expect(f.calls.filter((call) => call.path.includes("download/")).map((call) => call.accept)).toEqual([null]);
    await mounter.sync(sandbox);
    expect(writes).toHaveLength(2);
    f.corrupt();
    await expect(mounter.sync(sandbox)).rejects.toThrow("integrity verification");
  });

  it("rejects an unbound principal, absent source, disabled connection and revoked credential", async () => {
    const f = fixture();
    const input = { type: "paperless_document" as const, connection_id: "connection-a", document_id: 7, version_id: 12, variant: "archive" as const };
    await expect(f.service.resolve("tenant-a", { type: "user", id: "other" }, input)).rejects.toThrow("not authorized");
    await expect(f.service.resolve("tenant-a", principal, { ...input, connection_id: "foreign" })).rejects.toThrow("not authorized");
    await expect(f.service.resolve("tenant-a", principal, { ...input, version_id: 0 })).rejects.toThrow("required");
    await expect(f.service.resolve("tenant-a", principal, { ...input, variant: "latest" as never })).rejects.toThrow("required");
    await expect(f.service.resolve("tenant-b", principal, input)).rejects.toThrow("not authorized");
    const pinned = await f.service.resolve("tenant-a", principal, input);
    expect(sha(await f.service.bytes("tenant-a", pinned))).toBe(sha(archive));
    f.erase();
    await expect(f.service.bytes("tenant-a", pinned)).rejects.toThrow("403");
    f.disable();
    await expect(f.service.bytes("tenant-a", pinned)).rejects.toThrow("not authorized");
    const revoked = fixture();
    const revokedPin = await revoked.service.resolve("tenant-a", principal, input);
    revoked.revoke();
    await expect(revoked.service.bytes("tenant-a", revokedPin)).rejects.toThrow("credential unavailable");
  });

  it("reports the external worker's first-slice 4 MiB limit before downloading bytes", async () => {
    const f = fixture();
    f.oversize();
    expect((await f.service.detail("tenant-a", principal, "connection-a", 7, 12)).original)
      .toMatchObject({ selectable: false, reason: "Exceeds the 4 MiB input limit" });
    await expect(f.service.resolve("tenant-a", principal, { type: "paperless_document", connection_id: "connection-a", document_id: 7, version_id: 12, variant: "original" }))
      .rejects.toThrow("exceeds the 4 MiB input limit");
    expect(f.calls.some((call) => call.path.includes("download/"))).toBe(false);
  });
});
