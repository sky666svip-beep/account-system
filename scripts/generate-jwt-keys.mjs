#!/usr/bin/env node
import { createHash, generateKeyPairSync } from "node:crypto";

const HELP_TEXT = `用法：pnpm keys:generate -- [选项]

基于 Node.js 内置 node:crypto（零外部依赖）生成门户非对称 JWT 密钥对，并按 RFC 7638
计算确定性 SHA-256 JWK Thumbprint 作为默认 kid，输出可直接粘贴至 .env 的单行配置。

选项：
  --alg <EdDSA|RS256>     签名算法（默认：EdDSA，即 Ed25519；RS256 生成 2048 位 RSA 密钥对）
  --format <pem|jwk>      输出到 JWT_PRIVATE_KEY 的首选格式（默认：pem）
  --json                  以结构化 JSON 输出完整密钥对、kid 与脱敏公开 JWK/JWKS
  -h, --help              显示此帮助信息

示例：
  pnpm keys:generate
  pnpm keys:generate -- --alg=RS256 --format=pem
  pnpm keys:generate -- --alg=EdDSA --format=jwk --json
`;

function parseArgs(rawArgs) {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  const options = {
    alg: "EdDSA",
    format: "pem",
    json: false,
    help: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "-h" || token === "--help") {
      options.help = true;
      continue;
    }
    if (token === "--json") {
      options.json = true;
      continue;
    }
    if (token.startsWith("--alg=")) {
      options.alg = token.slice("--alg=".length).trim();
      continue;
    }
    if (token === "--alg" && i + 1 < args.length) {
      options.alg = args[i + 1].trim();
      i += 1;
      continue;
    }
    if (token.startsWith("--format=")) {
      options.format = token.slice("--format=".length).trim().toLowerCase();
      continue;
    }
    if (token === "--format" && i + 1 < args.length) {
      options.format = args[i + 1].trim().toLowerCase();
      i += 1;
      continue;
    }
    throw new Error(`未知参数：${token}（使用 --help 查看支持的选项）`);
  }

  if (options.alg !== "EdDSA" && options.alg !== "RS256") {
    throw new Error(
      `不支持的 --alg 值：${options.alg}（仅支持 EdDSA 或 RS256）`
    );
  }
  if (options.format !== "pem" && options.format !== "jwk") {
    throw new Error(
      `不支持的 --format 值：${options.format}（仅支持 pem 或 jwk）`
    );
  }

  return options;
}

/** 按 RFC 7638 规范计算规范化 JSON 的 SHA-256 Base64url JWK Thumbprint */
function computeRfc7638Thumbprint(publicJwk) {
  let canonical;
  if (publicJwk.kty === "OKP") {
    canonical = JSON.stringify({
      crv: publicJwk.crv,
      kty: publicJwk.kty,
      x: publicJwk.x,
    });
  } else if (publicJwk.kty === "RSA") {
    canonical = JSON.stringify({
      e: publicJwk.e,
      kty: publicJwk.kty,
      n: publicJwk.n,
    });
  } else {
    throw new Error(`不支持计算 JWK Thumbprint 的密钥类型：${publicJwk.kty}`);
  }
  return createHash("sha256").update(canonical, "utf8").digest("base64url");
}

function generateKeyMaterial(alg, format) {
  const { publicKey, privateKey } =
    alg === "EdDSA"
      ? generateKeyPairSync("ed25519")
      : generateKeyPairSync("rsa", {
          modulusLength: 2048,
          publicExponent: 0x10001,
        });

  const rawPublicJwk = publicKey.export({ format: "jwk" });
  const rawPrivateJwk = privateKey.export({ format: "jwk" });
  const kid = computeRfc7638Thumbprint(rawPublicJwk);

  // 严格白名单构造脱敏公开 JWK（绝不包含 d/p/q/dp/dq/qi/oth 等私钥字段）
  const publicJwk =
    alg === "EdDSA"
      ? {
          kty: "OKP",
          crv: "Ed25519",
          x: rawPublicJwk.x,
          use: "sig",
          alg: "EdDSA",
          kid,
        }
      : {
          kty: "RSA",
          n: rawPublicJwk.n,
          e: rawPublicJwk.e,
          use: "sig",
          alg: "RS256",
          kid,
        };

  const privateJwk = {
    ...rawPrivateJwk,
    use: "sig",
    alg,
    kid,
  };

  const privateKeyPem = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString()
    .trim();
  const publicKeyPem = publicKey
    .export({ type: "spki", format: "pem" })
    .toString()
    .trim();

  const privateKeyEnv =
    format === "jwk"
      ? JSON.stringify(privateJwk)
      : privateKeyPem.replace(/\r?\n/g, "\\n");
  const publicKeyEnv = publicKeyPem.replace(/\r?\n/g, "\\n");
  const publicJwkJson = JSON.stringify(publicJwk);

  return {
    alg,
    format,
    kid,
    privateKeyPem,
    privateKeyEnv,
    publicKeyPem,
    publicKeyEnv,
    privateJwk,
    publicJwk,
    jwks: { keys: [publicJwk] },
    env: {
      JWT_SIGNING_ALG: alg,
      JWT_KEY_ID: kid,
      JWT_PRIVATE_KEY: privateKeyEnv,
      JWT_PUBLIC_KEYS_PREVIOUS_ENTRY: publicJwkJson,
    },
  };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `错误：${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exit(1);
  }

  if (options.help) {
    process.stdout.write(HELP_TEXT);
    return;
  }

  const material = generateKeyMaterial(options.alg, options.format);

  if (options.json) {
    process.stdout.write(`${JSON.stringify(material, null, 2)}\n`);
    return;
  }

  const lines = [
    `# 非对称 JWT 密钥对已生成（算法：${material.alg}，格式：${material.format}）`,
    `# 确定性 RFC 7638 SHA-256 kid：${material.kid}`,
    "",
    "# 1. 直接粘贴到 .env / 密钥管理系统的签名私钥配置（请严格保密，切勿提交至代码仓库）：",
    `JWT_SIGNING_ALG=${material.env.JWT_SIGNING_ALG}`,
    `JWT_KEY_ID=${material.env.JWT_KEY_ID}`,
    `JWT_PRIVATE_KEY="${material.env.JWT_PRIVATE_KEY}"`,
    "",
    "# 2. 未来执行密钥轮换时，可将以下脱敏公钥 JWK 放入 JWT_PUBLIC_KEYS_PREVIOUS（支持单条或数组/JWKS）：",
    `# JWT_PUBLIC_KEYS_PREVIOUS='${material.env.JWT_PUBLIC_KEYS_PREVIOUS_ENTRY}'`,
    "",
    "# 3. 对应的 SPKI 公钥单行转义文本（可选替代 JWK）：",
    `# ${material.publicKeyEnv}`,
    "",
  ];
  process.stdout.write(lines.join("\n"));
}

main();
