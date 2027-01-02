/**
 * Adapter for @mondaycom/apps-sdk Storage & SecretsManager.
 * - On monday code runtime (with @mondaycom/apps-sdk installed): uses native monday Storage API
 *   (strictly tenant-isolated per accountId, zero external database!).
 * - In local offline dev / unit tests: uses deterministic InMemoryStorageAdapter.
 */

export class InMemoryStorageAdapter {
  constructor() {
    this._store = new Map();
  }

  async getJson(key) {
    const raw = this._store.get(key);
    if (raw === undefined) return null;
    return JSON.parse(raw);
  }

  async setJson(key, value, options = {}) {
    this._store.set(key, JSON.stringify(value));
    return { success: true, options };
  }

  async deleteKey(key) {
    const existed = this._store.delete(key);
    return { success: existed };
  }
}

export class MondayCodeStorageAdapter {
  constructor(sdkStorageInstance) {
    this._storage = sdkStorageInstance;
  }

  async getJson(key) {
    const res = await this._storage.get(key);
    if (!res || res.value == null) return null;
    return typeof res.value === 'string' ? JSON.parse(res.value) : res.value;
  }

  async setJson(key, value, options = {}) {
    const serialized = JSON.stringify(value);
    return this._storage.set(key, serialized, options);
  }

  async deleteKey(key) {
    return this._storage.delete(key);
  }
}

/**
 * Factory that lazily loads @mondaycom/apps-sdk if available and a token is provided,
 * otherwise cleanly falls back to InMemoryStorageAdapter for zero-dependency testing.
 */
export async function createStorageAdapter({ accessToken = null, forceMemory = false, fallbackStorage = null } = {}) {
  if (forceMemory || !accessToken) {
    return fallbackStorage ?? new InMemoryStorageAdapter();
  }

  try {
    const sdk = await import('@mondaycom/apps-sdk');
    const storage = new sdk.Storage(accessToken);
    return new MondayCodeStorageAdapter(storage);
  } catch {
    return fallbackStorage ?? new InMemoryStorageAdapter();
  }
}

/**
 * Helper to fetch a secret via @mondaycom/apps-sdk SecretsManager when deployed on monday code,
 * falling back to process.env for local development.
 */
export async function getAppSecret(key) {
  try {
    const sdk = await import('@mondaycom/apps-sdk');
    const secretsManager = new sdk.SecretsManager();
    const secret = secretsManager.get(key);
    if (secret !== undefined && secret !== null) {
      return secret;
    }
  } catch {
    // Fallback to environment variable outside monday code runtime
  }
  return process.env[key] ?? null;
}
