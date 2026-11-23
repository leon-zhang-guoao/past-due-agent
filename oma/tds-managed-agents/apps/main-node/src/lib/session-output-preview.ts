import { createHash, randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import type { ArtifactBundleManifest } from "@open-managed-agents/api-types";

export const MAX_SESSION_PREVIEW_BYTES = 32 * 1024 * 1024;
const maxEntries = 100;
const maxGrants = 128;
const maxHeldBytes = 64 * 1024 * 1024;
const grantTtlMs = 5 * 60_000;

const types: Readonly<Record<string, string>> = Object.freeze({
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", json: "application/json",
  map: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", woff2: "font/woff2",
  woff: "font/woff", ttf: "font/ttf", otf: "font/otf", txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8", wasm: "application/wasm", mp4: "video/mp4", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
});
const htmlFile = /\.html?$/i;
const zipFile = /\.zip$/i;

export interface PreviewArtifactMetadata {
  id: string;
  filename: string;
  sha256: string;
  bundle?: ArtifactBundleManifest;
  expires_at?: string;
}
interface PreviewSnapshot { artifact: PreviewArtifactMetadata; bytes: Uint8Array | null }
interface PreviewGrant { files: Map<string, Buffer>; entry: string; size: number; expiresAt: number }

function validBundlePath(path: string): boolean {
  return path.length > 0 && path.length <= 512 && !/[\\:\x00-\x1f\x7f]/.test(path) &&
    !path.startsWith("/") && path.split("/").every((part) => part.length > 0 && part !== "." && part !== ".." &&
      !part.startsWith(".") && part !== "node_modules" && part !== "__pycache__" && !/[. ]$/.test(part));
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

/** Bounded, in-memory reader for single-disk ZIPs; never extracts to disk. */
function readPreviewZip(bytes: Buffer): Map<string, Buffer> {
  const u16 = (offset: number) => bytes.readUInt16LE(offset);
  const u32 = (offset: number) => bytes.readUInt32LE(offset);
  function check(condition: unknown): asserts condition { if (!condition) throw new Error("Invalid preview ZIP"); }
  const endSignature = 0x06054b50;
  const centralSignature = 0x02014b50;
  const localSignature = 0x04034b50;
  const descriptorSignature = 0x08074b50;
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let end = bytes.length - 22;
  const minEnd = Math.max(0, end - 65535);
  while (end >= minEnd && (u32(end) !== endSignature || end + 22 + u16(end + 20) !== bytes.length)) end--;
  check(end >= minEnd && u16(end + 4) === 0 && u16(end + 6) === 0);
  const count = u16(end + 10);
  const centralStart = u32(end + 16);
  check(count > 0 && count <= maxEntries && count === u16(end + 8) && centralStart + u32(end + 12) === end);

  const entries: Array<{ local: number; flags: number; method: number; checksum: number; packed: number; size: number; name: Buffer; path: string; directory: boolean }> = [];
  const paths = new Map<string, boolean>();
  let total = 0;
  let fileCount = 0;
  let central = centralStart;
  for (let i = 0; i < count; i++) {
    check(central + 46 <= end && u32(central) === centralSignature && u16(central + 34) === 0);
    const flags = u16(central + 8);
    const method = u16(central + 10);
    const checksum = u32(central + 16);
    const packed = u32(central + 20);
    const size = u32(central + 24);
    const nameLength = u16(central + 28);
    const attributes = u32(central + 38);
    const mode = (attributes >>> 16) & 0o170000;
    const local = u32(central + 42);
    const next = central + 46 + nameLength + u16(central + 30) + u16(central + 32);
    check(next <= end && (flags & ~0x80e) === 0 && (method === 0 || method === 8));
    const name = bytes.subarray(central + 46, central + 46 + nameLength);
    check((flags & 0x800) || name.every((byte) => byte < 128));
    const decoded = utf8.decode(name);
    const directory = decoded.endsWith("/");
    const path = directory ? decoded.slice(0, -1) : decoded;
    const key = path.toLowerCase();
    check(validBundlePath(path) && !paths.has(key) && !(attributes & 0x400));
    check(mode === 0 || mode === (directory ? 0o040000 : 0o100000));
    check(directory ? size === 0 : !(attributes & 0x10) && ++fileCount <= maxEntries);
    check((total += size) <= MAX_SESSION_PREVIEW_BYTES && (method !== 0 || packed === size));
    paths.set(key, directory);
    entries.push({ local, flags, method, checksum, packed, size, name: Buffer.from(name), path, directory });
    central = next;
  }
  check(central === end && fileCount > 0);
  for (const path of paths.keys()) {
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) check(paths.get(segments.slice(0, i).join("/")) !== false);
  }
  let nextLocal = 0;
  const files = new Map<string, Buffer>();
  for (const entry of entries.sort((a, b) => a.local - b.local)) {
    const { local, flags, method, checksum, packed, size, name, path, directory } = entry;
    check(local === nextLocal && local + 30 <= centralStart && u32(local) === localSignature);
    check(u16(local + 6) === flags && u16(local + 8) === method && u16(local + 26) === name.length);
    const start = local + 30 + name.length + u16(local + 28);
    const finish = start + packed;
    check(finish <= centralStart && bytes.subarray(local + 30, local + 30 + name.length).equals(name));
    const matchesSizes = (offset: number) => u32(offset) === checksum && u32(offset + 4) === packed && u32(offset + 8) === size;
    nextLocal = finish;
    if (flags & 8) {
      check(matchesSizes(local + 14) || (u32(local + 14) === 0 && u32(local + 18) === 0 && u32(local + 22) === 0));
      if (finish + 16 <= centralStart && u32(finish) === descriptorSignature && matchesSizes(finish + 4)) nextLocal += 16;
      else { check(finish + 12 <= centralStart && matchesSizes(finish)); nextLocal += 12; }
    } else check(matchesSizes(local + 14));
    const data = bytes.subarray(start, finish);
    const content = method === 0 ? Buffer.from(data) : inflateRawSync(data, { maxOutputLength: size + 1 });
    check(content.length === size && crc32(content) === checksum);
    if (!directory) files.set(path, content);
  }
  check(nextLocal === centralStart);
  return files;
}

function decodeSnapshot(source: PreviewSnapshot): { files: Map<string, Buffer>; entry: string } {
  const { artifact, bytes } = source;
  if (!bytes || bytes.byteLength > MAX_SESSION_PREVIEW_BYTES ||
      createHash("sha256").update(bytes).digest("hex") !== artifact.sha256) throw new Error("Unsupported preview artifact");
  let files: Map<string, Buffer>;
  let entry: string;
  if (zipFile.test(artifact.filename)) {
    files = readPreviewZip(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const indexCandidates = [...files.keys()].filter((path) => path.split("/").at(-1) === "index.html");
    entry = artifact.bundle?.entry_path ?? (files.has("index.html")
      ? "index.html"
      : indexCandidates.length === 1 ? indexCandidates[0] : "");
    if (!validBundlePath(entry) || !htmlFile.test(entry)) throw new Error("Invalid preview entry");
  } else if (htmlFile.test(artifact.filename) && validBundlePath(artifact.filename) && !artifact.filename.includes("/")) {
    entry = artifact.filename;
    files = new Map([[entry, Buffer.from(bytes)]]);
  } else throw new Error("Unsupported preview artifact");
  const document = files.get(entry);
  if (!htmlFile.test(entry) || !document) throw new Error("Preview entry was not found");
  const markup = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(document);
  if (!/<[!a-z]/i.test(markup) || markup.includes("\0")) throw new Error("Invalid HTML preview entry");
  return { files, entry };
}

function responseHeaders() {
  return new Headers({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-DNS-Prefetch-Control": "off",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
}

/** Short-lived capability previews served from an OMA path, without using the authenticated Console origin from inside the document. */
export class SessionOutputPreview {
  private readonly origin: string;
  private readonly grants = new Map<string, PreviewGrant>();
  private heldBytes = 0;

  constructor(publicBaseUrl: string) {
    const url = new URL(publicBaseUrl);
    if (!(["http:", "https:"].includes(url.protocol)) || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
      throw new Error("PUBLIC_BASE_URL must be an HTTP(S) origin for Session output previews");
    }
    this.origin = url.origin;
  }

  async mint(source: PreviewSnapshot): Promise<{ url: string; expires_at: string } | { error: string; status: 404 | 422 | 503 }> {
    let decoded: { files: Map<string, Buffer>; entry: string };
    try { decoded = decodeSnapshot(source); }
    catch { return { error: "This Session output has no supported built HTML preview.", status: 422 }; }
    const now = Date.now();
    const sourceExpiry = source.artifact.expires_at ? Date.parse(source.artifact.expires_at) : Infinity;
    const expiresAt = Math.min(now + grantTtlMs, sourceExpiry);
    if (!(expiresAt > now)) return { error: "Artifact not found", status: 404 };
    for (const [id, grant] of this.grants) if (grant.expiresAt <= now) this.remove(id);
    const size = Array.from(decoded.files.values()).reduce((sum, bytes) => sum + bytes.length, 0);
    if (this.grants.size >= maxGrants || this.heldBytes + size > maxHeldBytes) {
      return { error: "Preview capacity reached. Try again shortly.", status: 503 };
    }
    const id = randomBytes(32).toString("base64url");
    this.grants.set(id, { ...decoded, size, expiresAt });
    this.heldBytes += size;
    setTimeout(() => this.remove(id), expiresAt - now).unref();
    return { url: `${this.origin}/__artifact-preview/${id}/`, expires_at: new Date(expiresAt).toISOString() };
  }

  private remove(id: string) {
    const grant = this.grants.get(id);
    if (!grant) return;
    this.heldBytes -= grant.size;
    this.grants.delete(id);
  }

  async dispatch(request: Request): Promise<Response> {
    const headers = responseHeaders();
    const notFound = () => new Response(null, { status: 404, headers });
    if (request.method !== "GET" && request.method !== "HEAD") return notFound();
    const url = new URL(request.url);
    const match = /^\/__artifact-preview\/([A-Za-z0-9_-]{43})(?:\/(.*))?$/.exec(url.pathname);
    if (!match) return notFound();
    const [, id, rawPath = ""] = match;
    const grant = this.grants.get(id);
    if (!grant || grant.expiresAt <= Date.now()) { this.remove(id); return notFound(); }
    if (!rawPath) {
      const entryPath = encodePath(grant.entry);
      headers.set("Content-Type", "text/html; charset=utf-8");
      headers.set("Content-Security-Policy", [
        "default-src 'none'", "frame-ancestors 'self'", `frame-src ${this.origin}/__artifact-preview/${id}/file/`,
        "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'",
      ].join("; "));
      const body = '<!doctype html><meta charset="utf-8"><title>Artifact preview</title>' +
        '<style>html,body,iframe{margin:0;width:100%;height:100%;border:0}iframe{display:block}</style>' +
        `<iframe title="Artifact content" sandbox="allow-scripts" referrerpolicy="no-referrer" src="${this.origin}/__artifact-preview/${id}/file/${entryPath}"></iframe>`;
      return new Response(request.method === "HEAD" ? null : body, { headers });
    }
    if (!rawPath.startsWith("file/")) return notFound();
    let path: string;
    try {
      const parts = rawPath.slice(5).split("/").map(decodeURIComponent);
      if (parts.some((part) => part.includes("/") || part.includes("\\"))) return notFound();
      path = parts.join("/");
    } catch { return notFound(); }
    if (!validBundlePath(path)) return notFound();
    const file = grant.files.get(path);
    if (!file) return notFound();
    const dot = path.split("/").at(-1)!.lastIndexOf(".");
    const extension = dot < 0 ? "" : path.split("/").at(-1)!.slice(dot + 1).toLowerCase();
    headers.set("Content-Type", types[extension] ?? "application/octet-stream");
    headers.set("Content-Length", String(file.length));
    headers.set("Access-Control-Allow-Origin", "null");
    const grantFileOrigin = `${this.origin}/__artifact-preview/${id}/file/`;
    if (htmlFile.test(path)) headers.set("Content-Security-Policy", [
      "default-src 'none'", "sandbox allow-scripts", "frame-ancestors 'self'", "webrtc 'block'", "base-uri 'none'", "form-action 'none'",
      `script-src 'unsafe-inline' ${grantFileOrigin}`, `style-src 'unsafe-inline' ${grantFileOrigin}`,
      `img-src data: blob: ${grantFileOrigin}`, `font-src data: ${grantFileOrigin}`,
      `media-src blob: ${grantFileOrigin}`, `connect-src ${grantFileOrigin}`, "frame-src 'none'",
    ].join("; "));
    else headers.set("Content-Security-Policy", "default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
    return new Response(request.method === "HEAD" ? null : new Uint8Array(file), { headers });
  }
}

function encodePath(path: string) { return path.split("/").map(encodeURIComponent).join("/"); }

export async function readSessionPreviewBlob(body: ReadableStream<Uint8Array>, size: number): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SESSION_PREVIEW_BYTES) {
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
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
