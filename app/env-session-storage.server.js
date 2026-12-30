// No-database session storage for single-store deployments (e.g. Vercel).
//
// Offline session source, in priority order:
//   1. Client-credentials grant: SHOPIFY_SHOP_DOMAIN +
//      SHOPIFY_SYNC_CLIENT_ID + SHOPIFY_SYNC_CLIENT_SECRET. A Dev Dashboard
//      custom app (e.g. "Discount Sync Token") installed on the shop issues
//      short-lived (~24h) Admin API tokens via
//      POST https://{shop}/admin/oauth/access_token
//      (grant_type=client_credentials). The token is cached in memory and
//      refreshed automatically before expiry — no database, no static token.
//   2. Static token: SHOPIFY_SHOP_DOMAIN + SHOPIFY_OFFLINE_ACCESS_TOKEN.
//   3. Neither: shopify.server.js falls back to Prisma/SQLite (Render).
//
// Online (admin user) sessions are kept in an in-memory Map: they are lost
// on cold start / redeploy, and the admin simply re-authenticates by
// opening the app again. That trade-off is acceptable for a single store.
import { Session } from "@shopify/shopify-api";

// Refresh the client-credentials token this long before it expires.
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function normalizeShopDomain(value) {
  if (!value) return "";
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

export function isEnvSessionStorageConfigured(env = process.env) {
  if (!normalizeShopDomain(env.SHOPIFY_SHOP_DOMAIN)) return false;
  return Boolean(
    (env.SHOPIFY_SYNC_CLIENT_ID && env.SHOPIFY_SYNC_CLIENT_SECRET) ||
      env.SHOPIFY_OFFLINE_ACCESS_TOKEN,
  );
}

export class EnvSessionStorage {
  // options.fetch / options.now are injectable for tests.
  constructor(env = process.env, options = {}) {
    this.shop = normalizeShopDomain(env.SHOPIFY_SHOP_DOMAIN);
    this.syncClientId = env.SHOPIFY_SYNC_CLIENT_ID || "";
    this.syncClientSecret = env.SHOPIFY_SYNC_CLIENT_SECRET || "";
    this.accessToken = env.SHOPIFY_OFFLINE_ACCESS_TOKEN || "";
    this.scope = env.SHOPIFY_OFFLINE_SCOPE || env.SCOPES || "";
    // Optional, only needed if expiring offline access tokens are in use.
    this.refreshToken = env.SHOPIFY_OFFLINE_REFRESH_TOKEN || undefined;
    this.fetch = options.fetch || globalThis.fetch;
    this.now = options.now || (() => Date.now());
    this.sessions = new Map();
    // Cached client-credentials token: {accessToken, scope, expiresAt}.
    this.cachedToken = null;
    this.tokenRequest = null;
    // Set when the offline session is deleted (e.g. app uninstalled) so the
    // env session is not resurrected within this instance. Removing the env
    // vars / redeploying is still required after an uninstall.
    this.envSessionDisabled = false;
  }

  get usesClientCredentials() {
    return Boolean(this.syncClientId && this.syncClientSecret);
  }

  offlineSessionId() {
    return `offline_${this.shop}`;
  }

  async fetchClientCredentialsToken() {
    const response = await this.fetch(
      `https://${this.shop}/admin/oauth/access_token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: this.syncClientId,
          client_secret: this.syncClientSecret,
        }),
      },
    );
    let data = null;
    try {
      data = await response.json();
    } catch {
      // Non-JSON body: handled by the status check below.
    }
    if (!response.ok || !data?.access_token) {
      // Log status + Shopify error code only — never the secret or token.
      const code = data?.error || "unknown_error";
      throw new Error(
        `Client credentials grant failed for ${this.shop}: HTTP ${response.status} (${code})`,
      );
    }
    const expiresInMs = (Number(data.expires_in) || 86399) * 1000;
    this.cachedToken = {
      accessToken: data.access_token,
      scope: data.scope || this.scope,
      expiresAt: this.now() + expiresInMs,
    };
    return this.cachedToken;
  }

  async getClientCredentialsToken() {
    if (
      this.cachedToken &&
      this.now() < this.cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS
    ) {
      return this.cachedToken;
    }
    // Dedupe concurrent refreshes (parallel webhooks on a cold instance).
    if (!this.tokenRequest) {
      this.tokenRequest = this.fetchClientCredentialsToken().finally(() => {
        this.tokenRequest = null;
      });
    }
    return this.tokenRequest;
  }

  buildSession(accessToken, scope, expiresAt) {
    return new Session({
      id: this.offlineSessionId(),
      shop: this.shop,
      state: "",
      isOnline: false,
      scope,
      accessToken,
      ...(expiresAt ? { expires: new Date(expiresAt) } : {}),
      ...(this.refreshToken && !this.usesClientCredentials
        ? { refreshToken: this.refreshToken }
        : {}),
    });
  }

  async buildOfflineSession() {
    if (!this.shop || this.envSessionDisabled) {
      return undefined;
    }
    if (this.usesClientCredentials) {
      try {
        const token = await this.getClientCredentialsToken();
        return this.buildSession(token.accessToken, token.scope, token.expiresAt);
      } catch (error) {
        // Sanitized message (no secret/token). Fall through to the static
        // token if one is configured; otherwise no session this request.
        console.error(error.message);
        if (!this.accessToken) return undefined;
      }
    }
    if (!this.accessToken) return undefined;
    return this.buildSession(this.accessToken, this.scope);
  }

  async storeSession(session) {
    // A refreshed offline token lands here and overrides the env token for
    // the life of this instance (static-token mode). In client-credentials
    // mode the freshly granted token always wins on load.
    this.sessions.set(session.id, session);
    if (session.id === this.offlineSessionId()) {
      this.envSessionDisabled = false;
    }
    return true;
  }

  async loadSession(id) {
    if (id === this.offlineSessionId()) {
      if (this.usesClientCredentials) {
        return this.buildOfflineSession();
      }
      if (this.sessions.has(id)) {
        return this.sessions.get(id);
      }
      return this.buildOfflineSession();
    }
    return this.sessions.get(id);
  }

  async deleteSession(id) {
    this.sessions.delete(id);
    if (id === this.offlineSessionId()) {
      this.envSessionDisabled = true;
      this.cachedToken = null;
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
    if (normalized === this.shop) {
      const offline = await this.buildOfflineSession();
      if (offline) {
        // Fresh env/client-credentials session replaces any stored copy.
        found.set(offline.id, offline);
      } else if (this.envSessionDisabled) {
        found.delete(this.offlineSessionId());
      }
    }
    return [...found.values()];
  }
}
