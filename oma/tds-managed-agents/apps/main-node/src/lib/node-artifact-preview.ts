import { createHash, randomBytes } from "node:crypto";
import type { ArtifactBundleManifest, ArtifactPreviewGrant } from "@open-managed-agents/api-types";
import { isBundlePath } from "./node-artifact-bundles.js";
import { readPreviewZip } from "./node-artifact-preview-zip.js";

export const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const maxHeldBytes = 64 * 1024 * 1024;
const maxGrants = 128;
const maxConcurrentLoads = 4;
const ttlMs = 5 * 60 * 1000;

const types: Readonly<Record<string, string>> = Object.freeze({
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", map: "application/json",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon",
  woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf",
  txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8",
  wasm: "application/wasm", mp4: "video/mp4", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
});
const mime = (path: string) => {
  const filename = path.split("/").at(-1)!;
  const dot = filename.lastIndexOf(".");
  const extension = dot < 0 ? "" : filename.slice(dot + 1).toLowerCase();
  return Object.hasOwn(types, extension) ? types[extension] : "application/octet-stream";
};
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const hostname = (url: URL) => url.hostname.replace(/\.$/, "");
const html = /\.html?$/i;
const zip = /\.zip$/i;

interface Snapshot {
  artifact: { filename: string; sha256: string; bundle?: ArtifactBundleManifest; expires_at?: string };
  bytes: Uint8Array | null;
}

interface Grant {
  files: Map<string, Buffer>;
  size: number;
  expiresAt: number;
}

function origin(value: string): URL {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== value.replace(/\/$/, "")) {
    throw new Error("Artifact preview configuration requires an HTTP(S) origin");
  }
  return url;
}

export class ArtifactPreview {
  private readonly preview: URL;
  private readonly console: URL;
  private readonly grants = new Map<string, Grant>();
  private heldBytes = 0;
  private pending = 0;

  constructor(previewOrigin: string, consoleOrigin: string, authCookieDomain?: string, apiOrigin?: string) {
    this.preview = origin(previewOrigin);
    this.console = origin(consoleOrigin);
    const apiHost = apiOrigin ? hostname(new URL(apiOrigin)) : undefined;
    const previewHost = hostname(this.preview);
    const cookieDomain = authCookieDomain?.replace(/^\.|\.$/g, "").toLowerCase();
    if (previewHost === hostname(this.console) || previewHost === apiHost || (cookieDomain &&
        (previewHost === cookieDomain || previewHost.endsWith("." + cookieDomain)))) {
      throw new Error("Artifact preview requires a separate hostname outside the Console authentication cookie domain");
    }
  }

  async mint(load: () => Promise<Snapshot | null>): Promise<ArtifactPreviewGrant | { error: string; status: 404 | 422 | 503 }> {
    if (this.pending >= maxConcurrentLoads) return { error: "Preview capacity reached. Try again shortly.", status: 503 as const };
    this.pending++;
    try {
      const source = await load();
      if (!source) return { error: "Artifact not found", status: 404 as const };
      let files: Map<string, Buffer>;
      let entry: string;
      try {
        const { artifact, bytes } = source;
        if (!bytes || bytes.byteLength > MAX_PREVIEW_BYTES || createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) throw new Error();
        if (zip.test(artifact.filename)) {
          files = readPreviewZip(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), MAX_PREVIEW_BYTES);
          const manifest = artifact.bundle;
          if (manifest && (manifest.members.length !== files.size ||
              manifest.members.some(({ path, size_bytes }) => files.get(path)?.length !== size_bytes))) throw new Error();
          entry = manifest?.entry_path ?? "index.html";
        } else if (html.test(artifact.filename) && isBundlePath(artifact.filename) && !artifact.filename.includes("/")) {
          entry = artifact.filename;
          files = new Map([[entry, Buffer.from(bytes)]]);
        } else throw new Error();
        const document = files.get(entry);
        if (!html.test(entry) || !document) throw new Error();
        const markup = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(document);
        if (!/<[!a-z]/i.test(markup) || markup.includes("\0")) throw new Error();
      } catch {
        return { error: "This Artifact has no supported built HTML preview.", status: 422 as const };
      }

      const now = Date.now();
      const sourceExpiry = source.artifact.expires_at;
      const expiresAt = Math.min(now + ttlMs, sourceExpiry ? Date.parse(sourceExpiry) : Infinity);
      if (!(expiresAt > now)) return { error: "Artifact not found", status: 404 as const };
      for (const [id, grant] of this.grants) if (grant.expiresAt <= now) this.remove(id);
      const size = Array.from(files.values()).reduce((sum, bytes) => sum + bytes.length, 0);
      if (this.grants.size >= maxGrants || this.heldBytes + size > maxHeldBytes) {
        return { error: "Preview capacity reached. Try again shortly.", status: 503 as const };
      }
      const id = randomBytes(32).toString("base64url");
      this.grants.set(id, { files, size, expiresAt });
      this.heldBytes += size;
      setTimeout(() => this.remove(id), expiresAt - now).unref();
      return { url: new URL(`/p/${id}/${encodePath(entry)}`, this.preview).href, expires_at: new Date(expiresAt).toISOString() };
    } finally {
      this.pending--;
    }
  }

  private remove(id: string) {
    const grant = this.grants.get(id);
    if (!grant) return;
    this.heldBytes -= grant.size;
    this.grants.delete(id);
  }

  /** Dispatch before Console middleware, tracing, request logging and auth. */
  dispatch(request: Request, main: (request: Request) => Response | Promise<Response>, rawTarget?: string) {
    const url = new URL(request.url);
    if (hostname(url) !== hostname(this.preview)) {
      // Keep grant-shaped paths out of the Console access log even if copied to its hostname.
      return /^\/p\/[A-Za-z0-9_-]{43}\//.test(url.pathname)
        ? new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } })
        : main(request);
    }

    const headers = new Headers({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    });
    const miss = () => new Response(null, { status: 404, headers });
    if (request.method !== "GET" && request.method !== "HEAD") return miss();
    const target = rawTarget?.split("?")[0] ?? url.pathname;
    const match = /^\/p\/([A-Za-z0-9_-]{43})\/(.+)$/.exec(target);
    if (!match) return miss();
    const [, id, encodedPath] = match;
    const grant = this.grants.get(id);
    if (!grant || grant.expiresAt <= Date.now()) {
      this.remove(id);
      return miss();
    }
    let path: string;
    try {
      const parts = encodedPath.split("/").map(decodeURIComponent);
      if (parts.some((part) => part.includes("/"))) return miss();
      path = parts.join("/");
    } catch { return miss(); }
    if (!isBundlePath(path)) return miss();
    const file = grant.files.get(path);
    if (!file) return miss();

    const prefix = new URL(`/p/${id}/`, this.preview).href;
    const topLevelDocument = request.headers.get("sec-fetch-dest") === "document";
    headers.set("Vary", "Origin, Sec-Fetch-Dest");
    if (html.test(path) && (topLevelDocument || url.searchParams.get("embed") === "1")) {
      // The trusted parent CSP fences the untrusted frame's self-navigation.
      // The nested document and SDK byte reads continue to use the same grant.
      const documentURL = new URL(encodePath(path), prefix).href;
      headers.set("Content-Security-Policy", [
        "default-src 'none'", `frame-ancestors ${this.console.origin}`, `frame-src ${prefix}`,
        "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'",
      ].join("; "));
      headers.set("Content-Type", "text/html; charset=utf-8");
      const document = '<!doctype html><meta charset="utf-8"><title>Artifact preview</title>' +
        '<style>body { margin: 0 } iframe { display: block; width: 100vw; height: 100vh; border: 0 }</style>' +
        `<iframe title="Artifact content" src="${documentURL}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>`;
      return new Response(request.method === "HEAD" ? null : document, { headers });
    }
    headers.set("Content-Security-Policy", [
      "default-src 'none'", "sandbox allow-scripts", `frame-ancestors ${this.console.origin} ${this.preview.origin}`,
      "webrtc 'block'", "base-uri 'none'", "form-action 'none'", `script-src 'unsafe-inline' ${prefix}`,
      `style-src 'unsafe-inline' ${prefix}`, `img-src data: blob: ${prefix}`,
      `font-src data: ${prefix}`, `media-src blob: ${prefix}`, `connect-src ${prefix}`,
    ].join("; "));
    if (request.headers.get("origin") === "null") headers.set("Access-Control-Allow-Origin", "null");
    headers.set("Content-Type", mime(path));
    headers.set("Content-Length", String(file.length));
    return new Response(request.method === "HEAD" ? null : new Uint8Array(file), { headers });
  }
}

/** Bound the bytes read from the saved-Artifact blob before ZIP processing. */
export async function readPreviewBlob(body: ReadableStream<Uint8Array>, size: number): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_PREVIEW_BYTES) {
    await body.cancel().catch(() => undefined);
    return null;
  }
  const bytes = new Uint8Array(size);
  const reader = body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return offset === size ? bytes : null;
      if (offset + value.length > size) return null;
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
