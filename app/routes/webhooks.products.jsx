import { authenticate } from "../shopify.server";
import { syncDiscounts } from "../discount-sync.server";
import { handleProductWebhook } from "../product-webhook.server";

export const action = async ({ request }) => {
  return handleProductWebhook(request, {
    authenticateWebhook: authenticate.webhook,
    sync: syncDiscounts,
  });
};
