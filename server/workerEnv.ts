export interface WorkerEnv {
  ASSETS?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  REALTIME_HUB?: {
    idFromName: (name: string) => unknown;
    get: (id: unknown) => { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
  };
  NODE_ENV?: string;
  STORAGE_CONFIG?: string;
  SESSION_SECRET?: string;
  ADMIN_NUMBER?: string;
  ADMIN_ACCOUNT_PASSWORD?: string;
  ADMIN_PASSCODE?: string;
  TURN_URL?: string;
  TURN_USERNAME?: string;
  TURN_CREDENTIAL?: string;
  [key: string]: unknown;
}

const SYNCED_ENV_KEYS: ReadonlyArray<string> = [
  'NODE_ENV',
  'STORAGE_CONFIG',
  'SESSION_SECRET',
  'ADMIN_NUMBER',
  'ADMIN_ACCOUNT_PASSWORD',
  'ADMIN_PASSCODE',
  'TURN_URL',
  'TURN_USERNAME',
  'TURN_CREDENTIAL',
];

/**
 * Mirrors Cloudflare Worker env/secrets onto process.env so shared Node server
 * modules (db, auth, admin, sessionVault, sharding, app) stay identical on Render and Workers.
 * STORAGE_CONFIG is the sole storage configuration source (no legacy DATABASE_URL or DATA_URL* syncing).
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
