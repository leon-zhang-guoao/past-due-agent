import {
  type EnvironmentService,
  toEnvironmentConfig,
} from "@open-managed-agents/environments-store";
import type { EnvironmentConfig } from "@open-managed-agents/shared";

const QUICK_START_ENVIRONMENT_NAME = "Quick Start execution";
const QUICK_START_ENVIRONMENT_DESCRIPTION =
  "OMA built-in local subprocess execution for Quick Start. Not recommended for production use.";

/** Materializes the deployment-provided Quick Start environment per workspace. */
export class EmbeddedQuickStartEnvironment {
  private readonly pending = new Map<string, Promise<EnvironmentConfig>>();

  constructor(private readonly environments: EnvironmentService) {}

  ensure(input: { tenantId: string }): Promise<EnvironmentConfig> {
    const existing = this.pending.get(input.tenantId);
    if (existing) return existing;

    const pending = this.ensureOne(input).finally(() => {
      this.pending.delete(input.tenantId);
    });
    this.pending.set(input.tenantId, pending);
    return pending;
  }

  private async ensureOne(input: { tenantId: string }): Promise<EnvironmentConfig> {
    const rows = await this.environments.list({
      tenantId: input.tenantId,
      includeArchived: false,
    });
    const existing = rows.find((row) =>
      row.config.type === "local_subprocess" && row.config.kind === "built_in",
    );
    if (existing) return toEnvironmentConfig(existing);

    const row = await this.environments.create({
      tenantId: input.tenantId,
      name: QUICK_START_ENVIRONMENT_NAME,
      description: QUICK_START_ENVIRONMENT_DESCRIPTION,
      config: {
        type: "local_subprocess",
        kind: "built_in",
        default: true,
      },
      status: "ready",
      metadata: { source: "deployment_quick_start" },
    });
    return toEnvironmentConfig(row);
  }
}
