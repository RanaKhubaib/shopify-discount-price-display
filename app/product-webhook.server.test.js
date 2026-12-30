import assert from "node:assert/strict";
import { test } from "node:test";
import { handleProductWebhook } from "./product-webhook.server.js";

const request = new Request("https://example.com/webhooks/products", {
  method: "POST",
});

test("product webhook re-runs the discount sync for the shop", async () => {
  const admin = { graphql: async () => ({}) };
  let syncedWith = null;

  const response = await handleProductWebhook(request, {
    authenticateWebhook: async () => ({
      shop: "farishaay.myshopify.com",
      session: { id: "offline_farishaay.myshopify.com" },
      topic: "PRODUCTS_UPDATE",
      admin,
    }),
    sync: async (receivedAdmin) => {
      syncedWith = receivedAdmin;
    },
  });

  assert.equal(response.status, 200);
  assert.equal(syncedWith, admin);
});

test("product webhook without a session acknowledges without syncing", async () => {
  let syncCalls = 0;

  const response = await handleProductWebhook(request, {
    authenticateWebhook: async () => ({
      shop: "farishaay.myshopify.com",
      session: undefined,
      topic: "PRODUCTS_UPDATE",
      admin: undefined,
    }),
    sync: async () => {
      syncCalls++;
    },
  });

  assert.equal(response.status, 200);
  assert.equal(syncCalls, 0);
});

test("product webhook returns 500 when the sync fails so Shopify retries", async () => {
  const response = await handleProductWebhook(request, {
    authenticateWebhook: async () => ({
      shop: "farishaay.myshopify.com",
      session: { id: "offline_farishaay.myshopify.com" },
      topic: "PRODUCTS_DELETE",
      admin: { graphql: async () => ({}) },
    }),
    sync: async () => {
      throw new Error("Shopify API unavailable");
    },
  });

  assert.equal(response.status, 500);
});
