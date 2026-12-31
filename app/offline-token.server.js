// Resolve the shop's OFFLINE access token for the settings-page capture
// section. Never returns an online (admin user) token: candidates are
// filtered to isOnline === false, and the authenticated session is only
// used when it is itself the offline session.
//
// Sources, in order:
//   1. The authenticate.admin session, when it is offline (freshest: the
//      library refreshes expiring offline tokens during authentication).
//   2. Stored sessions for the shop (sessionStorage.findSessionsByShop).
//   3. unauthenticated.admin(shop), which loads/refreshes the offline
//      session from storage.
//
// Returns {accessToken, refreshToken, expires} or null. Callers must never
// log the returned values.
function toToken(session) {
  if (!session || session.isOnline || !session.accessToken) return null;
  return {
    accessToken: session.accessToken,
    refreshToken: session.refreshToken || null,
    expires: session.expires ? new Date(session.expires).toISOString() : null,
  };
}

export async function getOfflineAccessToken({
  session,
  sessionStorage,
  unauthenticatedAdmin,
} = {}) {
  const fromAuth = toToken(session);
  if (fromAuth) return fromAuth;

  const shop = session?.shop;
  if (!shop) return null;

  if (sessionStorage?.findSessionsByShop) {
    try {
      const sessions = await sessionStorage.findSessionsByShop(shop);
      const offline = (sessions || [])
        .map(toToken)
        .filter(Boolean)
        // Prefer a token that can be refreshed, then the latest expiry.
        .sort((a, b) => {
          if (Boolean(b.refreshToken) !== Boolean(a.refreshToken)) {
            return b.refreshToken ? 1 : -1;
          }
          return String(b.expires || "").localeCompare(String(a.expires || ""));
        });
      if (offline.length > 0) return offline[0];
    } catch {
      // Fall through to unauthenticated.admin; never log session data.
    }
  }

  if (unauthenticatedAdmin) {
    try {
      const result = await unauthenticatedAdmin(shop);
      return toToken(result?.session);
    } catch {
      return null;
    }
  }
  return null;
}
