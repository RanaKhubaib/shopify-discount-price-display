// Handles products/create, products/update and products/delete webhooks by
// re-running the discount price sync, so the storefront price snapshot stays
// current whenever a product price (or anything else on a product) changes.
// Dependencies are injected so this logic can be unit tested without Shopify.
export async function handleProductWebhook(
  request,
  { authenticateWebhook, sync },
) {
  const { shop, session, topic, admin } = await authenticateWebhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  if (!session || !admin) {
    // No stored session (e.g. app not installed / session storage reset):
    // syncing is impossible until the merchant opens the app again.
    // Acknowledge so Shopify does not keep retrying a hopeless delivery.
    console.warn(
      `Skipping discount sync for ${shop}: no session available for ${topic}.`,
    );
    return new Response();
  }

  try {
    await sync(admin);
  } catch (error) {
    console.error(`Discount sync failed for ${shop} on ${topic}:`, error);
    // Non-2xx makes Shopify retry the delivery later.
    return new Response("Discount sync failed", { status: 500 });
  }

  return new Response();
}
