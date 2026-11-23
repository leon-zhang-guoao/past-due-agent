// Setup-on-warmup integration for SessionDO. Replaces the dumb
// "install everything every cold start" loop in SessionDO.doWarmUpSandbox
// (lines 1860-1880) with a marker-aware 3-path flow:
//
//   warm     → markers in /tmp + /workspace match → no-op
//   restored → /tmp marker gone but /workspace marker survived backup
//              → only re-install apt (lang packages already in /workspace
//              came back via main-line-2 workspace restore)
//   fresh    → both markers gone → full setup
//
// Lang packages (pip/npm/cargo/go) are redirected to /workspace/.<lang>/
// so they're captured by the existing /workspace backup. Apt installs to
// /usr (system dirs) which can't be backed up via SDK whitelist — accepted
// cost on cold restart.
//
// Demo + benchmarks: apps/agent/src/demo/env-prep/test-worker (worktree).
//
// Migration history:
//   - SessionDO previously ran inline `pip install` etc. as plain shell on
//     every cold start (~30-60s wasted).
//   - GitHub-CI base_snapshot path was tried + reverted (commit 02d7d2d).
//   - This module is the third design (after lazy-snapshot + per-DO-prep
//     attempts), validated against AMA's setup-script pattern.

export interface PackageList {
  pip?: string[];
  npm?: string[];
  apt?: string[];
  cargo?: string[];
  gem?: string[];   // accepted in input but skipped in output (no ruby in sandbox-base)
  go?: string[];
}

export interface EnvironmentPreparationResult {
  status: "ready" | "degraded";
  path: "not_required" | "fresh";
  durationMs: number;
  error?: string;
  /** False only when retrying cannot change a validated configuration error. */
  retryable?: boolean;
}

export type EnvironmentPreparationPhase =
  | "install_dependencies"
  | "activate_environment"
  | "run_healthcheck"
  | "ready";

export interface EnvironmentPreparationProgress {
  phase: EnvironmentPreparationPhase;
  status: "running" | "completed" | "failed";
}

const WARM_MARKER = "/tmp/.oma-setup-warm";
const RESTORED_MARKER = "/workspace/.oma-setup-restored";

/**
 * Wrapped exec result. SessionDO's CloudflareSandbox.exec returns a
 * single string formatted as "exit=N\n<stdout>\nstderr: <stderr>" — we
 * parse it back into structured form.
 */
interface ExecLike {
  (cmd: string, timeout?: number): Promise<string>;
}

function parseExec(raw: string): { exitCode: number; stdout: string; stderr: string } {
  const m = raw.match(/^exit=(-?\d+)\n?/);
  const localFailure = raw.match(/\n?\[exit exit=(-?\d+)\]\s*$/);
  const localSignal = raw.match(/\n?\[exit signal=[^\]]+\]\s*$/);
  const localError = raw.match(/^\[error: ([^\]]+)\]\s*$/);
  // LocalSubprocessSandbox returns successful stdout with no marker and adds
  // `[exit exit=N]` only on failure; Cloudflare returns `exit=N` first.
  const exitCode = m ? parseInt(m[1], 10) : localFailure ? parseInt(localFailure[1], 10) : (localSignal || localError) ? 1 : 0;
  const rest = m
    ? raw.slice(m[0].length)
    : localFailure
      ? raw.slice(0, localFailure.index).trimEnd()
      : raw;
  const stderrMarker = "\nstderr: ";
  const idx = rest.indexOf(stderrMarker);
  if (idx >= 0) {
    return { exitCode, stdout: rest.slice(0, idx), stderr: rest.slice(idx + stderrMarker.length) };
  }
  return { exitCode, stdout: rest, stderr: "" };
}

/**
 * Probe THIS container's setup state. Returns:
 *   "warm"     — same instance that ran setup, total no-op
 *   "restored" — fresh container, /workspace restored from backup; re-apt
 *   "fresh"    — neither marker matches; run full setup
 */
async function probeSetupState(
  exec: ExecLike,
  fullHash: string,
  langHash: string,
): Promise<"warm" | "restored" | "fresh"> {
  try {
    const raw = await exec(
      `WARM=$(cat ${WARM_MARKER} 2>/dev/null || echo MISSING); ` +
      `REST=$(cat ${RESTORED_MARKER} 2>/dev/null || echo MISSING); ` +
      `echo "WARM=$WARM"; echo "REST=$REST"`,
      15_000,
    );
    const { stdout } = parseExec(raw);
    const warm = (stdout.match(/WARM=(\S+)/)?.[1] ?? "MISSING").trim();
    const rest = (stdout.match(/REST=(\S+)/)?.[1] ?? "MISSING").trim();
    if (warm === fullHash) return "warm";
    if (rest === langHash) return "restored";
    return "fresh";
  } catch {
    return "fresh";
  }
}

/** Generate the apt-only install script. Empty string if no apt packages. */
function buildAptScript(apt: string[] | undefined): string {
  if (!apt || apt.length === 0) return "";
  return `apt-get update -qq && apt-get install -y -qq --no-install-recommends ${apt.map(shellQuote).join(" ")}`;
}

/**
 * Generate the full setup script (apt + langs to /workspace).
 *
 * Lang sections write to:
 *   pip   → /workspace/.venv (via uv venv + uv pip install --python)
 *   npm   → /workspace/.npm-global (via npm config set prefix)
 *   cargo → /workspace/.cargo (CARGO_HOME)
 *   go    → /workspace/.go (GOPATH/GOBIN)
 *
 * Also writes /workspace/.oma-env so callers can `source` it for PATH.
 */
function buildFullSetupScript(
  packages: PackageList | undefined,
  workspaceRoot = "/workspace",
  pipRequirementsFiles: string[] = [],
): string {
  if (!packages && pipRequirementsFiles.length === 0) return "";
  const packageList = packages ?? {};
  const sections: string[] = [];

  const apt = buildAptScript(packageList.apt);
  if (apt) sections.push(apt);

  const pip = packageList.pip ?? [];
  if (pip.length > 0 || pipRequirementsFiles.length > 0) {
    const python = `${workspaceRoot}/.venv/bin/python`;
    const pythonPackages = `${workspaceRoot}/.python-packages`;
    const ensureVenv =
      `if command -v uv >/dev/null 2>&1; then ` +
      `[ -d ${shellQuote(`${workspaceRoot}/.venv`)} ] || uv venv ${shellQuote(`${workspaceRoot}/.venv`)}; ` +
      `else PYTHON=$(command -v python3 || command -v python || true); ` +
      `test -n "$PYTHON" || { echo 'python interpreter not found' >&2; exit 127; }; ` +
      `if [ ! -d ${shellQuote(`${workspaceRoot}/.venv`)} ]; then ` +
      `if "$PYTHON" -m venv ${shellQuote(`${workspaceRoot}/.venv`)}; then :; ` +
      `else rm -rf ${shellQuote(`${workspaceRoot}/.venv`)}; mkdir -p ${shellQuote(pythonPackages)}; fi; fi; fi`;
    const install = (args: string) =>
      `if command -v uv >/dev/null 2>&1; then uv pip install --python ${shellQuote(python)} -q ${args}; ` +
        `elif [ -x ${shellQuote(python)} ]; then ${shellQuote(python)} -m pip install -q ${args}; ` +
        `else "$PYTHON" -m pip install -q --target ${shellQuote(pythonPackages)} ${args}; fi`;
    sections.push(
      `mkdir -p ${shellQuote(workspaceRoot)}`,
      ensureVenv,
      ...(pip.length > 0
        ? [install(pip.map(shellQuote).join(" "))]
        : []),
      ...pipRequirementsFiles.map((file) =>
        install(`-r ${shellQuote(file)}`),
      ),
    );
  }

  const npm = packageList.npm ?? [];
  if (npm.length > 0) {
    sections.push(
      `mkdir -p ${shellQuote(`${workspaceRoot}/.npm-global`)}`,
      `npm config set prefix ${shellQuote(`${workspaceRoot}/.npm-global`)}`,
      `npm install -g --silent ${npm.map(shellQuote).join(" ")}`,
    );
  }

  const cargo = packageList.cargo ?? [];
  if (cargo.length > 0) {
    sections.push(
      `export CARGO_HOME=${shellQuote(`${workspaceRoot}/.cargo`)}`,
      `mkdir -p $CARGO_HOME`,
      `cargo install --quiet ${cargo.map(shellQuote).join(" ")}`,
    );
  }

  const go = packageList.go ?? [];
  if (go.length > 0) {
    sections.push(
      `export GOPATH=${shellQuote(`${workspaceRoot}/.go`)} GOMODCACHE=${shellQuote(`${workspaceRoot}/.go/pkg/mod`)} GOBIN=${shellQuote(`${workspaceRoot}/.go/bin`)}`,
      `mkdir -p $GOBIN`,
      ...go.map((pkg) => `go install ${shellQuote(pkg)}`),
    );
  }

  if (sections.length === 0) return "";

  // Always emit /workspace/.oma-env so the agent shell can source it. Keep
  // this printf-based: some isolated transports reject embedded newlines.
  sections.push(
    `printf '%s\\n' ` + [
      `export PATH=${workspaceRoot}/.venv/bin:${workspaceRoot}/.npm-global/bin:${workspaceRoot}/.cargo/bin:${workspaceRoot}/.go/bin:$PATH`,
      `export PYTHONPATH=${workspaceRoot}/.python-packages:$PYTHONPATH`,
      `export CARGO_HOME=${workspaceRoot}/.cargo`,
      `export GOPATH=${workspaceRoot}/.go`,
      `export GOMODCACHE=${workspaceRoot}/.go/pkg/mod`,
    ].map(shellQuote).join(" ") + ` > ${shellQuote(`${workspaceRoot}/.oma-env`)}`,
  );

  return sections.join("\n");
}

function unsupportedPackagesError(packages: PackageList | undefined): string | undefined {
  return packages?.gem?.length
    ? "gem packages are not supported by the current sandbox image"
    : undefined;
}

function commandArgumentLineBreakError(
  packages: PackageList | undefined,
  input: { workspaceRoot: string; pipRequirementsFiles?: string[]; healthchecks?: string[] },
): string | undefined {
  const values = [
    input.workspaceRoot,
    ...(input.pipRequirementsFiles ?? []),
    ...(input.healthchecks ?? []),
    ...Object.values(packages ?? {}).flatMap((items) => items ?? []),
  ];
  return values.some((value) => /[\r\n]/.test(value))
    ? "dependency preparation does not permit carriage returns or newlines in declared paths, packages, or healthchecks"
    : undefined;
}

/**
 * Shared Node/CF preparation path for new sandboxes. It deliberately does
 * not use the CF workspace-backup markers: callers that own durable restore
 * can continue using ensureSetupApplied(), while runtimes without that
 * lifecycle get a deterministic full preparation plus command activation.
 */
export async function prepareEnvironment(
  sandbox: { exec: ExecLike; setEnvVars?: (env: Record<string, string>) => Promise<void> },
  packages: PackageList | undefined,
  input: {
    workspaceRoot: string;
    pipRequirementsFiles?: string[];
    healthchecks?: string[];
    onProgress?: (event: EnvironmentPreparationProgress) => void;
  },
): Promise<EnvironmentPreparationResult> {
  const requirementsFiles = input.pipRequirementsFiles ?? [];
  const healthchecks = input.healthchecks ?? [];
  if ((!packages || !Object.values(packages).some((items) => items?.length)) && requirementsFiles.length === 0 && healthchecks.length === 0) {
    return { status: "ready", path: "not_required", durationMs: 0 };
  }
  const unsupported = unsupportedPackagesError(packages);
  if (unsupported) {
    return {
      status: "degraded",
      path: "fresh",
      durationMs: 0,
      error: unsupported,
      retryable: false,
    };
  }
  const lineBreakError = commandArgumentLineBreakError(packages, input);
  if (lineBreakError) {
    return { status: "degraded", path: "fresh", durationMs: 0, error: lineBreakError, retryable: false };
  }
  const startedAt = Date.now();
  try {
    const script = buildFullSetupScript(packages, input.workspaceRoot, requirementsFiles);
    // OpenShell's RPC command argument forbids line breaks. The generated
    // setup has no heredocs, so semicolon joining preserves shell semantics
    // while keeping all sandbox providers on one common preparation path.
    const command = `set -e; ${script.replace(/[\r\n]+/g, "; ")}`;
    input.onProgress?.({ phase: "install_dependencies", status: "running" });
    const raw = await sandbox.exec(command, 600_000);
    const result = parseExec(raw);
    if (result.exitCode !== 0) {
      input.onProgress?.({ phase: "install_dependencies", status: "failed" });
      return {
        status: "degraded",
        path: "fresh",
        durationMs: Date.now() - startedAt,
        error: `full_setup_failed exit=${result.exitCode}: ${(result.stderr || result.stdout || "").slice(-300)}`,
      };
    }
    input.onProgress?.({ phase: "install_dependencies", status: "completed" });
    input.onProgress?.({ phase: "activate_environment", status: "running" });
    await activatePreparedEnvironment(sandbox, input.workspaceRoot);
    input.onProgress?.({ phase: "activate_environment", status: "completed" });
    for (const healthcheck of healthchecks) {
      // Some legacy executors cannot persist setEnvVars.  Run healthchecks
      // with the prepared toolchain first even on those adapters.
      const preparedPath = `${input.workspaceRoot}/.venv/bin:${input.workspaceRoot}/.npm-global/bin:${input.workspaceRoot}/.cargo/bin:${input.workspaceRoot}/.go/bin`;
      const pythonPackages = `${input.workspaceRoot}/.python-packages`;
      input.onProgress?.({ phase: "run_healthcheck", status: "running" });
      const check = parseExec(await sandbox.exec(`set -e; export PATH=${shellQuote(preparedPath)}:$PATH; export PYTHONPATH=${shellQuote(pythonPackages)}:$PYTHONPATH; ${healthcheck}`, 60_000));
      if (check.exitCode !== 0) {
        input.onProgress?.({ phase: "run_healthcheck", status: "failed" });
        return {
          status: "degraded",
          path: "fresh",
          durationMs: Date.now() - startedAt,
          error: `healthcheck_failed exit=${check.exitCode}: ${(check.stderr || check.stdout || "").slice(-300)}`,
        };
      }
      input.onProgress?.({ phase: "run_healthcheck", status: "completed" });
    }
    input.onProgress?.({ phase: "ready", status: "completed" });
    return { status: "ready", path: "fresh", durationMs: Date.now() - startedAt };
  } catch (error) {
    input.onProgress?.({ phase: "install_dependencies", status: "failed" });
    return {
      status: "degraded",
      path: "fresh",
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function activatePreparedEnvironment(
  sandbox: { exec: ExecLike; setEnvVars?: (env: Record<string, string>) => Promise<void> },
  workspaceRoot: string,
): Promise<void> {
  if (!sandbox.setEnvVars) return;
  const rawPath = await sandbox.exec(`printf %s "$PATH"`, 15_000);
  const currentPath = parseExec(rawPath).stdout.trim();
  await sandbox.setEnvVars({
    PATH: `${workspaceRoot}/.venv/bin:${workspaceRoot}/.npm-global/bin:${workspaceRoot}/.cargo/bin:${workspaceRoot}/.go/bin:${currentPath}`,
    PYTHONPATH: `${workspaceRoot}/.python-packages`,
    CARGO_HOME: `${workspaceRoot}/.cargo`,
    GOPATH: `${workspaceRoot}/.go`,
    GOMODCACHE: `${workspaceRoot}/.go/pkg/mod`,
    OMA_ENV_ROOT: workspaceRoot,
  });
}

/**
 * Hash of just the lang section (anything that lives in /workspace and
 * survives backup). Used by the RESTORED_MARKER for the "/workspace
 * restored, only re-apt" optimization.
 */
function langHash(packages: PackageList | undefined): string {
  return fnv1a(JSON.stringify({
    pip: packages?.pip ?? [],
    npm: packages?.npm ?? [],
    cargo: packages?.cargo ?? [],
    go: packages?.go ?? [],
  }));
}

/**
 * Hash of the full config (apt + langs). Used by WARM_MARKER for the
 * "same container, no work needed" fast path.
 */
function fullHash(packages: PackageList | undefined): string {
  return fnv1a(JSON.stringify({
    apt: packages?.apt ?? [],
    pip: packages?.pip ?? [],
    npm: packages?.npm ?? [],
    cargo: packages?.cargo ?? [],
    go: packages?.go ?? [],
  }));
}

/**
 * Main entry point. Replaces SessionDO's inline package install loop.
 *
 * Called from doWarmUpSandbox AFTER container is ready AND workspace
 * backup has been restored.
 *
 * onProgress lets the caller emit step events to its own observers
 * (event log, frontend SSE). Step names align with the demo:
 *   - "running_setup"      for fresh path
 *   - "reinstalling_apt"   for restored path (less alarming label)
 */
export async function ensureSetupApplied(
  sandbox: { exec: ExecLike; setEnvVars?: (env: Record<string, string>) => Promise<void> },
  packages: PackageList | undefined,
  onProgress?: (event: { kind: "step"; step: "running_setup" | "reinstalling_apt"; reason?: string } | { kind: "done"; path: "warm" | "restored" | "fresh"; durationMs: number }) => void,
): Promise<{ path: "warm" | "restored" | "fresh"; durationMs: number; error?: string }> {
  const startMs = Date.now();
  const unsupported = unsupportedPackagesError(packages);
  if (unsupported) {
    return { path: "fresh", durationMs: Date.now() - startMs, error: unsupported };
  }
  const fHash = fullHash(packages);
  const lHash = langHash(packages);

  const state = await probeSetupState(sandbox.exec, fHash, lHash);

  if (state === "warm") {
    if (packages && Object.values(packages).some((items) => items?.length)) {
      try {
        await activatePreparedEnvironment(sandbox, "/workspace");
      } catch (error) {
        return {
          path: "warm",
          durationMs: Date.now() - startMs,
          error: `environment_activation_failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    onProgress?.({ kind: "done", path: "warm", durationMs: Date.now() - startMs });
    return { path: "warm", durationMs: Date.now() - startMs };
  }

  if (state === "restored") {
    onProgress?.({ kind: "step", step: "reinstalling_apt" });
    const aptScript = buildAptScript(packages?.apt);
    if (aptScript) {
      const raw = await sandbox.exec(`set -e; ${aptScript}`, 180_000);
      const r = parseExec(raw);
      if (r.exitCode !== 0) {
        return {
          path: "restored",
          durationMs: Date.now() - startMs,
          error: `apt_install_failed exit=${r.exitCode}: ${(r.stderr || r.stdout || "").slice(-300)}`,
        };
      }
    }
    await sandbox.exec(
      `echo "${fHash}" > ${WARM_MARKER}; echo "${lHash}" > ${RESTORED_MARKER}`,
    );
    if (packages && Object.values(packages).some((items) => items?.length)) {
      try {
        await activatePreparedEnvironment(sandbox, "/workspace");
      } catch (error) {
        return {
          path: "restored",
          durationMs: Date.now() - startMs,
          error: `environment_activation_failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    onProgress?.({ kind: "done", path: "restored", durationMs: Date.now() - startMs });
    return { path: "restored", durationMs: Date.now() - startMs };
  }

  // fresh
  onProgress?.({ kind: "step", step: "running_setup" });
  const fullScript = buildFullSetupScript(packages);
  if (fullScript) {
    const raw = await sandbox.exec(`set -e; ${fullScript}`, 600_000);
    const r = parseExec(raw);
    if (r.exitCode !== 0) {
      return {
        path: "fresh",
        durationMs: Date.now() - startMs,
        error: `full_setup_failed exit=${r.exitCode}: ${(r.stderr || r.stdout || "").slice(-300)}`,
      };
    }
  }
  await sandbox.exec(
    `echo "${fHash}" > ${WARM_MARKER}; echo "${lHash}" > ${RESTORED_MARKER}`,
  );
  if (packages && Object.values(packages).some((items) => items?.length)) {
    try {
      await activatePreparedEnvironment(sandbox, "/workspace");
    } catch (error) {
      return {
        path: "fresh",
        durationMs: Date.now() - startMs,
        error: `environment_activation_failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  onProgress?.({ kind: "done", path: "fresh", durationMs: Date.now() - startMs });
  return { path: "fresh", durationMs: Date.now() - startMs };
}

// ---- helpers ----

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
