import { afterEach, describe, expect, it, vi } from "vitest";
import { createCfLogger } from "../src/logger/cf";
import { getLogger, NoopLogger, setRootLogger } from "../src/root";

afterEach(() => {
  setRootLogger(new NoopLogger());
  vi.restoreAllMocks();
});

describe("root logger bootstrap", () => {
  it("activates module loggers created before the root logger is configured", () => {
    setRootLogger(new NoopLogger());
    const moduleLogger = getLogger("session-registry");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    setRootLogger(createCfLogger());
    moduleLogger.info({ op: "session_registry.turn_preparation", duration_ms: 60_000 }, "turn preparation");

    expect(logSpy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(logSpy.mock.calls[0]![0] as string);
    expect(entry).toMatchObject({
      module: "session-registry",
      op: "session_registry.turn_preparation",
      duration_ms: 60_000,
    });
  });
});
