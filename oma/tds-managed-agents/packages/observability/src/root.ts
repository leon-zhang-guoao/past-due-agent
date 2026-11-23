// Process-wide root-logger registry so package-level code can call
// `getLogger("memory-store")` without taking a Logger as a constructor
// arg. main-node bootstrap calls `setRootLogger(...)` once; packages
// pull a child logger off it lazily.

import type {
  Logger,
  LogBindings,
  LogLevel,
  MetricsRecorder,
  Tracer,
  Span,
  SpanOptions,
  RecordableEvent,
} from "./types";

export class NoopLogger implements Logger {
  trace(): void {}
  debug(): void {}
  info(): void {}
  warn(): void {}
  error(): void {}
  fatal(): void {}
  child(): Logger {
    return this;
  }
}

export class NoopMetricsRecorder implements MetricsRecorder {
  counter(): void {}
  histogram(): void {}
  gauge(): void {}
  recordEvent(_event: RecordableEvent): void {}
}

export class NoopSpan implements Span {
  setAttribute(): void {}
  setAttributes(): void {}
  recordException(): void {}
  setStatus(): void {}
  end(): void {}
}

export class NoopTracer implements Tracer {
  startSpan(_name: string, _options?: SpanOptions): Span {
    return new NoopSpan();
  }
  startActiveSpan<T>(
    _name: string,
    fn: (span: Span) => T | Promise<T>,
    _options?: SpanOptions,
  ): T | Promise<T> {
    return fn(new NoopSpan());
  }
}

let rootLogger: Logger = new NoopLogger();
let rootLoggerConfigured = false;

/** A module logger may be created during static imports, before bootstrap
 * calls setRootLogger(). Resolve its target when it emits, not when it is
 * created, so early module imports do not permanently capture NoopLogger. */
class RootBoundLogger implements Logger {
  private cachedRoot?: Logger;
  private cachedChild?: Logger;

  constructor(private readonly bindings: LogBindings) {}

  private target(): Logger {
    if (this.cachedRoot !== rootLogger) {
      this.cachedRoot = rootLogger;
      this.cachedChild = rootLogger.child(this.bindings);
    }
    return this.cachedChild!;
  }

  private write(level: LogLevel, value: string | LogBindings, msg?: string): void {
    const target = this.target();
    if (typeof value === "string") target[level](value);
    else target[level](value, msg);
  }

  trace(value: string | LogBindings, msg?: string): void { this.write("trace", value, msg); }
  debug(value: string | LogBindings, msg?: string): void { this.write("debug", value, msg); }
  info(value: string | LogBindings, msg?: string): void { this.write("info", value, msg); }
  warn(value: string | LogBindings, msg?: string): void { this.write("warn", value, msg); }
  error(value: string | LogBindings, msg?: string): void { this.write("error", value, msg); }
  fatal(value: string | LogBindings, msg?: string): void { this.write("fatal", value, msg); }
  child(bindings: LogBindings): Logger {
    return new RootBoundLogger({ ...this.bindings, ...bindings });
  }
}

export function setRootLogger(logger: Logger): void {
  rootLogger = logger;
  rootLoggerConfigured = !(logger instanceof NoopLogger);
}

/** True after a host installs a process logger with setRootLogger(). */
export function isRootLoggerConfigured(): boolean {
  return rootLoggerConfigured;
}

/** `getLogger("memory-store")` returns a late-bound child of the bootstrap
 * logger. Calls before setRootLogger remain no-ops; later calls use the
 * configured logger even when the module was imported before bootstrap. */
export function getLogger(module: string, extra?: LogBindings): Logger {
  return new RootBoundLogger({ module, ...(extra ?? {}) });
}
