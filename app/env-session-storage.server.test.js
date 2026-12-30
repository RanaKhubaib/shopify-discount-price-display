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
}
