// No-database session storage for single-store deployments (e.g. Vercel).
//
// When SHOPIFY_SHOP_DOMAIN and SHOPIFY_OFFLINE_ACCESS_TOKEN are set, the
// offline session for that one shop is constructed from environment
// variables, so webhooks and background sync work with no database at all.
// Online (admin user) sessions are kept in an in-memory Map: they are lost
// on cold start / redeploy, and the admin simply re-authenticates by
// opening the app again. That trade-off is acceptable for a single store.
//
// When the env vars are not set, shopify.server.js falls back to the
// existing Prisma/SQLite storage, so Render behaviour is unchanged.
import { Session } from "@shopify/shopify-api";

export function normalizeShopDomain(value) {
  if (!value) return "";
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

export function isEnvSessionStorageConfigured(env = process.env) {
  return Boolean(
    normalizeShopDomain(env.SHOPIFY_SHOP_DOMAIN) &&
      env.SHOPIFY_OFFLINE_ACCESS_TOKEN,
  );
}

export class EnvSessionStorage {
  constructor(env = process.env) {
    this.shop = normalizeShopDomain(env.SHOPIFY_SHOP_DOMAIN);
    this.accessToken = env.SHOPIFY_OFFLINE_ACCESS_TOKEN || "";
    this.scope = env.SHOPIFY_OFFLINE_SCOPE || env.SCOPES || "";
    // Optional, only needed if expiring offline access tokens are in use.
    this.refreshToken = env.SHOPIFY_OFFLINE_REFRESH_TOKEN || undefined;
    this.sessions = new Map();
    // Set when the offline session is deleted (e.g. app uninstalled) so the
    // env session is not resurrected within this instance. Removing the env
    // vars / redeploying is still required after an uninstall.
    this.envSessionDisabled = false;
  }

  offlineSessionId() {
    return `offline_${this.shop}`;
  }

  buildOfflineSession() {
    if (!this.shop || !this.accessToken || this.envSessionDisabled) {
      return undefined;
    }
    return new Session({
      id: this.offlineSessionId(),
      shop: this.shop,
      state: "",
      isOnline: false,
      scope: this.scope,
      accessToken: this.accessToken,
      ...(this.refreshToken ? { refreshToken: this.refreshToken } : {}),
    });
  }

  async storeSession(session) {
    // A refreshed offline token lands here and overrides the env token for
    // the life of this instance. On cold start the env token is used again,
    // so rotated tokens must be updated in the env vars (see README).
    this.sessions.set(session.id, session);
    if (session.id === this.offlineSessionId()) {
      this.envSessionDisabled = false;
    }
    return true;
  }

  async loadSession(id) {
    if (this.sessions.has(id)) {
      return this.sessions.get(id);
    }
    if (id === this.offlineSessionId()) {
      return this.buildOfflineSession();
    }
    return undefined;
  }

  async deleteSession(id) {
    this.sessions.delete(id);
    if (id === this.offlineSessionId()) {
      this.envSessionDisabled = true;
    }
    return true;
  }

  async deleteSessions(ids) {
    for (const id of ids) {
      await this.deleteSession(id);
    }
    return true;
  }

  async findSessionsByShop(shop) {
    const normalized = normalizeShopDomain(shop);
    const found = new Map();
    for (const session of this.sessions.values()) {
      if (normalizeShopDomain(session.shop) === normalized) {
        found.set(session.id, session);
      }
    }
    if (normalized === this.shop && !found.has(this.offlineSessionId())) {
      const offline = this.buildOfflineSession();
      if (offline) {
        found.set(offline.id, offline);
      }
    }
    return [...found.values()];
  }
}
