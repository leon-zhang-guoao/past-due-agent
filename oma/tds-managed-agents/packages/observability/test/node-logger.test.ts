import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import pretty from "pino-pretty";
import { createNodeLogger, nodePrettyOptions } from "../src/logger/node";
import { redactErrorText } from "../src/errors";

describe("node logger", () => {
  afterEach(() => vi.restoreAllMocks());

  it("emits the same UTC JSON record contract as the fallback logger", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    const logger = await createNodeLogger({ pretty: false, bindings: { service: "main-node" } });
    logger.info({ op: "session.start", session_id: "ses_123" }, "starting");

    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]!);
    expect(record.ts).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(Number.isNaN(Date.parse(record.ts))).toBe(false);
    expect(record).toMatchObject({
      level: "info",
      msg: "starting",
      service: "main-node",
      op: "session.start",
      session_id: "ses_123",
    });
  });

  it("normalizes errors without leaking bearer credentials", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);

    const logger = await createNodeLogger({ pretty: false });
    logger.error({ err: new TypeError("Authorization: Bearer top-secret") }, "provider failed");

    const serialized = lines.join("");
    expect(serialized).toContain('"name":"TypeError"');
    expect(serialized).toContain("provider failed");
    expect(serialized).not.toContain("top-secret");
  });

  it("redacts and bounds credentials in plain-object errors", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    const logger = await createNodeLogger({ pretty: false });
    logger.error({ err: {
      message: 'Authorization: Bearer plain-object-secret api_key="api-key-secret"',
      api_key: "api-key-secret",
      padding: "x".repeat(3000),
    } }, "provider failed");

    const serialized = lines.join("");
    expect(serialized).not.toContain("plain-object-secret");
    expect(serialized).not.toContain("api-key-secret");
    expect(serialized.length).toBeLessThan(2500);
    expect(serialized).toContain("[REDACTED]");
    expect(serialized).not.toContain("Authorization: Bearer");
    expect(redactErrorText(JSON.stringify({ api_key: "api-key-secret" }))).toBe('{"api_key":"[REDACTED]"}');

    lines.length = 0;
    logger.error({ err: { message: "provider-response-body-secret embedded in message", responseBody: "provider-response-body-secret" } }, "provider failed");
    const bodySerialized = lines.join("");
    expect(bodySerialized).not.toContain("provider-response-body-secret");

    lines.length = 0;
    logger.error({ err: Object.assign(new Error("provider-response-body-secret embedded in message"), {
      responseBody: "provider-response-body-secret",
    }) }, "provider failed");
    const errorSerialized = lines.join("");
    expect(errorSerialized).not.toContain("provider-response-body-secret");
    expect(errorSerialized).toContain("Provider response omitted");
  });

  it("pretty output keeps the UTC timestamp and record context", async () => {
    const formatter = pretty({ ...nodePrettyOptions, colorize: false });
    const chunks: string[] = [];
    formatter.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
    formatter.write(`${JSON.stringify({
      ts: "2026-11-19T15:06:11.380Z",
      level: "info",
      msg: "starting",
      service: "main-node",
      op: "session.start",
      session_id: "ses_pretty",
    })}\n`);
    formatter.end();
    await once(formatter, "end");

    const output = chunks.join("");
    expect(output).toMatch(/\d{4}-\d\d-\d\dT[^\s]+Z/);
    expect(output).toContain("main-node");
    expect(output).toContain("session.start");
    expect(output).toContain("ses_pretty");
    expect(output).toContain("starting");
  });
});
