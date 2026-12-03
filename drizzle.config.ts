import { config as loadEnv } from "dotenv";
import { defineConfig } from "drizzle-kit";

// 优先加载本地开发环境变量，其次回退到 .env
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://portal:portal_secret_change_me@localhost:5432/account_portal";

const isPglite = databaseUrl.startsWith("pglite://");
const pglitePath = isPglite ? databaseUrl.replace(/^pglite:\/\//, "") : "";

export default defineConfig({
  schema: "./packages/shared/src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  ...(isPglite
    ? {
        driver: "pglite",
        dbCredentials: {
          url: pglitePath || ".data/pglite",
        },
      }
    : {
        dbCredentials: {
          url: databaseUrl,
        },
      }),
});
