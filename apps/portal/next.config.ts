import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppNextConfig } from "@account-system/shared/next-config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig = createAppNextConfig({
  appDir: __dirname,
  extraServerExternalPackages: ["nodemailer"],
});

export default nextConfig;
