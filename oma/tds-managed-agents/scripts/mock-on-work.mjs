#!/usr/bin/env node

import { appendFileSync } from "node:fs";

const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort("SIGINT"));
process.once("SIGTERM", () => shutdown.abort("SIGTERM"));

const work = await readJsonFromStdin();
const record = {
  level: "info",
  message: "mock on-work received assignment",
  received_at: new Date().toISOString(),
  work_id: process.env.OMA_WORK_ID ?? work?.id ?? null,
  session_id: process.env.OMA_SESSION_ID ?? work?.data?.id ?? null,
  environment_id: process.env.OMA_ENVIRONMENT_ID ?? work?.environment_id ?? null,
  worker_id: process.env.OMA_WORKER_ID ?? null,
  lease_epoch: work?.lease_epoch ?? null,
  state: work?.state ?? null,
};

console.log(JSON.stringify(record));

const logPath = process.env.MOCK_ON_WORK_LOG?.trim();
if (logPath) {
  appendFileSync(logPath, `${JSON.stringify(record)}\n`, "utf8");
}

const sleepMs = Number(process.env.MOCK_ON_WORK_SLEEP_MS ?? 0);
if (Number.isFinite(sleepMs) && sleepMs > 0) {
  await delay(sleepMs, shutdown.signal);
}

if (shutdown.signal.aborted) {
  process.exit(0);
}

async function readJsonFromStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

function delay(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
