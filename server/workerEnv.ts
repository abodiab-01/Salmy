import type { DurableObjectNamespace, Fetcher } from '@cloudflare/workers-types';
import { STORAGE_CONFIG_ENV_KEY } from './sharding/configurationManager.ts';

export interface WorkerEnv {
  ASSETS?: Fetcher;
  REALTIME_HUB?: DurableObjectNamespace;
  NODE_ENV?: string;
  STORAGE_CONFIG?: string;
  SESSION_SECRET?: string;
  ADMIN_NUMBER?: string;
  ADMIN_ACCOUNT_PASSWORD?: string;
  ADMIN_PASSCODE?: string;
  TURN_CONFIG?: string;
  TURN_KEY_ID?: string;
  TURN_API_TOKEN?: string;
  TURN_KEY_TTL?: string;
  ALLOWED_ORIGINS?: string;
  [key: string]: unknown;
}

const STATIC_APP_ENV_KEYS: ReadonlyArray<string> = [
  'NODE_ENV',
  STORAGE_CONFIG_ENV_KEY,
  'SESSION_SECRET',
  'ADMIN_NUMBER',
  'ADMIN_ACCOUNT_PASSWORD',
  'ADMIN_PASSCODE',
  'TURN_CONFIG',
  'TURN_KEY_ID',
  'TURN_API_TOKEN',
  'TURN_KEY_TTL',
  'ALLOWED_ORIGINS',
];

/**
 * Mirrors Cloudflare Worker env/secrets onto process.env so shared Node server modules
 * stay identical on Render and Workers.
 *
 * Syncs ONLY `STORAGE_CONFIG` for storage configuration and `TURN_CONFIG` for static TURN
 * configuration (plus Cloudflare Realtime TURN and non-storage app vars).
 * NEVER syncs standalone `DATABASE_URL*`, `OBJECT_STORAGE*`, `AWS_*`, `S3_BUCKET*`,
 * `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`, or legacy variables.
 */
export function syncWorkerEnv(env: WorkerEnv): void {
  const proc = globalThis.process;
  if (!proc || !proc.env) return;

  for (const key of STATIC_APP_ENV_KEYS) {
    const val = env[key];
    if (typeof val === 'string') {
      if (proc.env[key] !== val) {
        proc.env[key] = val;
      }
    } else if (key in proc.env) {
      delete proc.env[key];
    }
  }
}
