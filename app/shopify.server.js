import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import {
  EnvSessionStorage,
  isEnvSessionStorageConfigured,
} from "./env-session-storage.server";
import { LazyPrismaSessionStorage } from "./lazy-prisma-session-storage.server";

// No-database mode (single store, e.g. Vercel): when SHOPIFY_SHOP_DOMAIN +
// sync client credentials (or a static offline token) are set, sessions
// come from env vars and Prisma is never loaded. Otherwise existing
// Prisma/SQLite storage is used unchanged (Render).
const storage = isEnvSessionStorageConfigured()
  ? new EnvSessionStorage()
  : new LazyPrismaSessionStorage();

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.July26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage: storage,
  distribution: AppDistribution.AppStore,
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.July26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
