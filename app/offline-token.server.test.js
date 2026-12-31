import assert from "node:assert/strict";
import test from "node:test";
import { getOfflineAccessToken } from "./offline-token.server.js";

const shop = "farishaay.myshopify.com";

test("returns authenticated offline session token + refresh token", async () => {
  const result = await getOfflineAccessToken({
    session: {
      shop,
      isOnline: false,
      accessToken: "offline-token",
      refreshToken: "refresh-token",
      expires: new Date("2026-12-31T01:00:00Z"),
    },
  });
  assert.deepEqual(result, {
    accessToken: "offline-token",
    refreshToken: "refresh-token",
    expires: "2026-12-31T01:00:00.000Z",
  });
});

test("never returns an online user token; uses stored offline session", async () => {
  const result = await getOfflineAccessToken({
    session: { shop, isOnline: true, accessToken: "online-token" },
    sessionStorage: {
      findSessionsByShop: async () => [
        { shop, isOnline: true, accessToken: "online-token" },
        { shop, isOnline: false, accessToken: "stored-offline" },
      ],
    },
  });
  assert.equal(result.accessToken, "stored-offline");
});

test("falls back to unauthenticated.admin offline session", async () => {
  const result = await getOfflineAccessToken({
    session: { shop, isOnline: true, accessToken: "online-token" },
    sessionStorage: { findSessionsByShop: async () => [] },
    unauthenticatedAdmin: async (requestedShop) => {
      assert.equal(requestedShop, shop);
      return {
        session: { shop, isOnline: false, accessToken: "unauth-offline" },
      };
    },
  });
  assert.equal(result.accessToken, "unauth-offline");
});

test("returns null when no offline token exists", async () => {
  assert.equal(
    await getOfflineAccessToken({
      session: { shop, isOnline: true, accessToken: "online-token" },
      sessionStorage: { findSessionsByShop: async () => [] },
      unauthenticatedAdmin: async () => {
        throw new Error("no session");
      },
    }),
    null,
  );
});
