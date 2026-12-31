// No-database session storage for single-store deployments (e.g. Vercel).
//
// Offline session source, in priority order:
//   1. Static token (below) when set: an explicit SHOPIFY_OFFLINE_ACCESS_TOKEN
//      wins, so a broken client-credentials grant (e.g. shop_not_permitted)
//      is not retried on every request once the fallback token is in place.
//   2. Client-credentials grant: SHOPIFY_SHOP_DOMAIN +
//      SHOPIFY_SYNC_CLIENT_ID + SHOPIFY_SYNC_CLIENT_SECRET. A Dev Dashboard
//      custom app (e.g. "Discount Sync Token") installed on the shop issues
//      short-lived (~24h) Admin API tokens via
//      POST https://{shop}/admin/oauth/access_token
//      (grant_type=client_credentials). The token is cached in memory and
//      refreshed automatically before expiry — no database, no static token.
//      Static token: SHOPIFY_SHOP_DOMAIN + SHOPIFY_OFFLINE_ACCESS_TOKEN
//      (+ SHOPIFY_OFFLINE_REFRESH_TOKEN for expiring offline tokens).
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
    (env.SHOPIFY_SYNC_CLIENT_ID?.trim() &&
      env.SHOPIFY_SYNC_CLIENT_SECRET?.trim()) ||
      env.SHOPIFY_OFFLINE_ACCESS_TOKEN?.trim(),
  );
}

// Make a Shopify error field safe to log: single line, bounded length, and
// with any credential values redacted (Shopify error text can repeat the
// client_id, and must never leak the secret/token into logs).
export function sanitizeGrantError(value, secrets = []) {
  let text = String(value ?? "").replace(/\s+/g, " ").trim();
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text.slice(0, 300);
}

export class EnvSessionStorage {
  // options.fetch / options.now are injectable for tests.
  constructor(env = process.env, options = {}) {
    this.shop = normalizeShopDomain(env.SHOPIFY_SHOP_DOMAIN);
    // Trim: dashboard copy-paste can add stray whitespace/newlines, which
    // makes Shopify reject the grant with an opaque HTTP 400.
    this.syncClientId = (env.SHOPIFY_SYNC_CLIENT_ID || "").trim();
    this.syncClientSecret = (env.SHOPIFY_SYNC_CLIENT_SECRET || "").trim();
    this.accessToken = (env.SHOPIFY_OFFLINE_ACCESS_TOKEN || "").trim();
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
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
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
      // Log Shopify's error + error_description (sanitized) so failures are
      // diagnosable from logs — e.g. shop_not_permitted (app/store org
      // mismatch) vs app_not_installed vs application_cannot_be_found.
      // Never log the secret, token, or raw response body.
      const secrets = [this.syncClientSecret, this.syncClientId, this.accessToken];
      const code =
        sanitizeGrantError(data?.error, secrets) || "unknown_error";
      const description = sanitizeGrantError(
        data?.error_description || data?.errors,
        secrets,
      );
      throw new Error(
        `Client credentials grant failed for ${this.shop}: HTTP ${response.status} (${code})${description ? ` - ${description}` : ""}`,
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
      ...(this.refreshToken ? { refreshToken: this.refreshToken } : {}),
    });
  }

  async buildOfflineSession() {
    if (!this.shop || this.envSessionDisabled) {
      return undefined;
    }
    // Explicit static token wins over the client-credentials grant.
    if (this.accessToken) {
      return this.buildSession(this.accessToken, this.scope);
    }
    if (this.usesClientCredentials) {
      try {
        const token = await this.getClientCredentialsToken();
        return this.buildSession(token.accessToken, token.scope, token.expiresAt);
      } catch (error) {
        // Sanitized message (no secret/token); no session this request.
        console.error(error.message);
        return undefined;
      }
    }
    return undefined;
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
      // A stored offline session (fresh from OAuth / token refresh) is
      // newer than any env token, so it wins within this instance.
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
      if (offline && !found.has(offline.id)) {
        found.set(offline.id, offline);
      } else if (this.envSessionDisabled) {
        found.delete(this.offlineSessionId());
      }
    }
    return [...found.values()];
  }
}
