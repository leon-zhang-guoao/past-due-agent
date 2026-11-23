CREATE INDEX `idx_agent_schedules_due`
  ON `agent_schedules` (`status`, `next_run_at`, `lease_until`);
