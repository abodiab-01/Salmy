export interface WorkerEnv {
  ASSETS: Fetcher;
  REALTIME_HUB: DurableObjectNamespace;
  NODE_ENV?: string;
  DATABASE_URL?: string;
  SESSION_SECRET?: string;
  ADMIN_NUMBER?: string;
  ADMIN_ACCOUNT_PASSWORD?: string;
  ADMIN_PASSCODE?: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
}

const SYNCED_ENV_KEYS: ReadonlyArray<keyof WorkerEnv> = [
  'NODE_ENV',
  'DATABASE_URL',
  'SESSION_SECRET',
  'ADMIN_NUMBER',
  'ADMIN_ACCOUNT_PASSWORD',
  'ADMIN_PASSCODE',
  'EMAIL_FROM',
  'RESEND_API_KEY',
  'TURN_URL',
  'TURN_USERNAME',
  'TURN_CREDENTIAL',
];

/**
 * Mirrors Cloudflare Worker env/secrets onto process.env so shared Node server
 * modules (db, auth, admin, sessionVault, app) stay identical on Render and Workers.
 */
export function syncWorkerEnv(env: WorkerEnv): void {
  const proc = globalThis.process;
  if (!proc || !proc.env) return;

  for (const key of SYNCED_ENV_KEYS) {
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
