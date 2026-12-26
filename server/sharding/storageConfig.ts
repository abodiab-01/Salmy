/**
 * Re-exports the unified STORAGE_CONFIG JSON Configuration Manager.
 * All storage settings MUST be declared inside the single `STORAGE_CONFIG` JSON env var.
 */
export {
  OBJECT_STORAGE_KEY_REGEX,
  POSTGRES_KEY_REGEX,
  REQUIRED_OBJECT_STORAGE_FIELDS,
  STORAGE_CONFIG_ENV_KEY,
  buildObjectStorageUrl,
  buildSafeStorageConfigSummary,
  loadStorageConfig,
  parseStorageConfigJson,
  validatePostgresDsn,
} from './configurationManager.ts';
export type {
  DiscoveredStorageResource,
  DynamicStorageConfigResult,
  RequiredObjectStorageField,
  StorageConfigDiagnostic,
  StorageDiagnosticGroup,
} from './configurationManager.ts';
