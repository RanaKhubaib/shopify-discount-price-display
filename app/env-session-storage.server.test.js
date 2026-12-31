import assert from "node:assert/strict";
import test from "node:test";

// @shopify/shopify-api is only needed for the Session class; stub it if the
// package is not installed in this environment by importing the module
// under test dynamically after checking availability.
let EnvSessionStorage;
let isEnvSessionStorageConfigured;
try {
  ({ EnvSessionStorage, isEnvSessionStorageConfigured } = await import(
    "./env-session-storage.server.js"
  ));
} catch {
  test("env session storage (skipped: @shopify/shopify-api not installed)", {
    skip: true,
  }, () => {});
}

const env = {
  SHOPIFY_SHOP_DOMAIN: "https://farishaay.myshopify.com/",
  SHOPIFY_OFFLINE_ACCESS_TOKEN: "test-token",
  SCOPES: "read_discounts,read_products,write_products",
};

if (EnvSessionStorage) {
  test("configured only when shop domain and token are set", () => {
    assert.equal(isEnvSessionStorageConfigured(env), true);
    assert.equal(isEnvSessionStorageConfigured({}), false);
    assert.equal(
      isEnvSessionStorageConfigured({ SHOPIFY_SHOP_DOMAIN: "x.myshopify.com" }),
      false,
    );
  });

  test("loadSession returns offline session built from env", async () => {
    const storage = new EnvSessionStorage(env);
    const session = await storage.loadSession(
      "offline_farishaay.myshopify.com",
    );
    assert.equal(session.shop, "farishaay.myshopify.com");
    assert.equal(session.accessToken, "test-token");
    assert.equal(session.isOnline, false);
    assert.equal(session.scope, env.SCOPES);
    assert.equal(await storage.loadSession("offline_other.myshopify.com"), undefined);
  });

  test("findSessionsByShop finds env offline session (webhook path)", async () => {
    const storage = new EnvSessionStorage(env);
    const sessions = await storage.findSessionsByShop(
      "farishaay.myshopify.com",
    );
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, "offline_farishaay.myshopify.com");
    assert.deepEqual(await storage.findSessionsByShop("other.myshopify.com"), []);
  });

  test("online sessions are in-memory; stored offline overrides env", async () => {
    const storage = new EnvSessionStorage(env);
    const online = {
      id: "online-session",
      shop: "farishaay.myshopify.com",
      isOnline: true,
      accessToken: "online-token",
    };
    assert.equal(await storage.storeSession(online), true);
    assert.equal((await storage.loadSession("online-session")).accessToken, "online-token");

    const refreshed = {
      id: "offline_farishaay.myshopify.com",
      shop: "farishaay.myshopify.com",
      isOnline: false,
      accessToken: "refreshed-token",
    };
    await storage.storeSession(refreshed);
    assert.equal(
      (await storage.loadSession(refreshed.id)).accessToken,
      "refreshed-token",
    );
    assert.equal((await storage.findSessionsByShop(env.SHOPIFY_SHOP_DOMAIN)).length, 2);
  });

  test("deleteSession removes online and disables env offline session", async () => {
    const storage = new EnvSessionStorage(env);
    await storage.deleteSession("offline_farishaay.myshopify.com");
    assert.equal(
      await storage.loadSession("offline_farishaay.myshopify.com"),
      undefined,
    );
    assert.deepEqual(
      await storage.findSessionsByShop("farishaay.myshopify.com"),
      [],
    );
  });

  const syncEnv = {
    SHOPIFY_SHOP_DOMAIN: "farishaay.myshopify.com",
    SHOPIFY_SYNC_CLIENT_ID: "sync-client-id",
    SHOPIFY_SYNC_CLIENT_SECRET: "sync-client-secret",
    SCOPES: "read_discounts,read_products,write_products",
  };

  function mockTokenFetch(calls, { fail = false } = {}) {
    return async (url, init) => {
      calls.push({ url, init });
      if (fail) {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            error: "shop_not_permitted",
            error_description:
              "Client credentials cannot be performed on this shop. (secret sync-client-secret must not leak)",
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: `granted-token-${calls.length}`,
          scope: "read_discounts,read_products,write_products",
          expires_in: 86399,
        }),
      };
    };
  }

  test("client credentials: configured, token fetched, cached, refreshed near expiry", async () => {
    assert.equal(isEnvSessionStorageConfigured(syncEnv), true);
    assert.equal(
      isEnvSessionStorageConfigured({
        SHOPIFY_SHOP_DOMAIN: "x.myshopify.com",
        SHOPIFY_SYNC_CLIENT_ID: "only-id",
      }),
      false,
    );

    const calls = [];
    let nowMs = 1_000_000;
    const storage = new EnvSessionStorage(syncEnv, {
      fetch: mockTokenFetch(calls),
      now: () => nowMs,
    });

    const first = await storage.loadSession("offline_farishaay.myshopify.com");
    assert.equal(first.accessToken, "granted-token-1");
    assert.equal(first.scope, syncEnv.SCOPES);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://farishaay.myshopify.com/admin/oauth/access_token",
    );
    assert.equal(calls[0].init.method, "POST");
    assert.equal(
      calls[0].init.headers["Content-Type"],
      "application/x-www-form-urlencoded",
    );
    const body = new URLSearchParams(calls[0].init.body.toString());
    assert.equal(body.get("grant_type"), "client_credentials");
    assert.equal(body.get("client_id"), "sync-client-id");
    assert.equal(body.get("client_secret"), "sync-client-secret");

    // Cache reuse: webhook path + reload make no new request.
    const sessions = await storage.findSessionsByShop("farishaay.myshopify.com");
    assert.equal(sessions[0].accessToken, "granted-token-1");
    await storage.loadSession("offline_farishaay.myshopify.com");
    assert.equal(calls.length, 1);

    // Near expiry (inside 5-minute margin): refresh automatically.
    nowMs += 86399 * 1000 - 60 * 1000;
    const refreshed = await storage.loadSession(
      "offline_farishaay.myshopify.com",
    );
    assert.equal(refreshed.accessToken, "granted-token-2");
    assert.equal(calls.length, 2);
  });

  test("client credentials failure falls back to static token, no secret leaked", async () => {
    const calls = [];
    const errors = [];
    const originalError = console.error;
    console.error = (msg) => errors.push(String(msg));
    try {
      const storage = new EnvSessionStorage(
        { ...syncEnv, SHOPIFY_OFFLINE_ACCESS_TOKEN: "static-token" },
        { fetch: mockTokenFetch(calls, { fail: true }) },
      );
      const session = await storage.loadSession(
        "offline_farishaay.myshopify.com",
      );
      assert.equal(session.accessToken, "static-token");
    } finally {
      console.error = originalError;
    }
    assert.equal(errors.length, 1);
    assert.match(errors[0], /HTTP 400 \(shop_not_permitted\)/);
    assert.match(
      errors[0],
      /Client credentials cannot be performed on this shop/,
    );
    assert.doesNotMatch(errors[0], /sync-client-secret/);
    assert.match(errors[0], /\[redacted\]/);
  });

  test("client credentials env values are trimmed before grant", async () => {
    const calls = [];
    const storage = new EnvSessionStorage(
      {
        ...syncEnv,
        SHOPIFY_SYNC_CLIENT_ID: "  sync-client-id\n",
        SHOPIFY_SYNC_CLIENT_SECRET: "\tsync-client-secret  ",
      },
      { fetch: mockTokenFetch(calls) },
    );
    const session = await storage.loadSession(
      "offline_farishaay.myshopify.com",
    );
    assert.equal(session.accessToken, "granted-token-1");
    const body = new URLSearchParams(calls[0].init.body.toString());
    assert.equal(body.get("client_id"), "sync-client-id");
    assert.equal(body.get("client_secret"), "sync-client-secret");
    assert.equal(calls[0].init.headers.Accept, "application/json");
  });

  test("client credentials failure without static token returns no session", async () => {
    const calls = [];
    const originalError = console.error;
    console.error = () => {};
    try {
      const storage = new EnvSessionStorage(syncEnv, {
        fetch: mockTokenFetch(calls, { fail: true }),
      });
      assert.equal(
        await storage.loadSession("offline_farishaay.myshopify.com"),
        undefined,
      );
      assert.deepEqual(
        await storage.findSessionsByShop("farishaay.myshopify.com"),
        [],
      );
    } finally {
      console.error = originalError;
    }
  });
}
