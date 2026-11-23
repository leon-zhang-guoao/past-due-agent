export interface EnvironmentWorkerKey {
  id: string;
  environment_id: string;
  name: string;
  prefix: string;
  created_at: string;
}

export interface MintedEnvironmentWorkerKey extends EnvironmentWorkerKey {
  key: string;
}
