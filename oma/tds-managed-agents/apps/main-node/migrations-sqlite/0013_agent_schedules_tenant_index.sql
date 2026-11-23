CREATE INDEX `idx_agent_schedules_tenant`
  ON `agent_schedules` (`tenant_id`, `created_at`);
