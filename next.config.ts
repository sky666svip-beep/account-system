import type { NextConfig } from "next";

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

const nextConfig: NextConfig = {
  // 开启 standalone 输出以构建精简容器镜像，支持无状态水平扩展
  output: "standalone",
  // 原生 N-API、WASM 与 Node SMTP 传输依赖由运行时直接加载，避免被打包器错误内联
  serverExternalPackages: [
    "@node-rs/argon2",
    "@electric-sql/pglite",
    "nodemailer",
  ],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: SECURITY_HEADERS,
      },
    ];
  },
};

export default nextConfig;
