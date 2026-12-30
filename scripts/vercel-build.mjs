// Vercel build: skip all database setup in no-database mode
// (SHOPIFY_SHOP_DOMAIN + sync client credentials or a static offline token
// set). Otherwise keep the previous behaviour: Prisma generate + schema
// push, then build.
import { execSync } from "node:child_process";

function run(command) {
  execSync(command, { stdio: "inherit", shell: true });
}

const noDatabase = Boolean(
  process.env.SHOPIFY_SHOP_DOMAIN &&
    ((process.env.SHOPIFY_SYNC_CLIENT_ID &&
      process.env.SHOPIFY_SYNC_CLIENT_SECRET) ||
      process.env.SHOPIFY_OFFLINE_ACCESS_TOKEN),
);

if (noDatabase) {
  console.log("No-database mode: skipping Prisma setup.");
} else {
  run("node scripts/db.mjs setup");
}
run("npm run build");
