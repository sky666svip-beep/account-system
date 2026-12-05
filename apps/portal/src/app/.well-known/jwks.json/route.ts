import { NextResponse } from "next/server";
import { getPortalPublicJwks } from "@account-system/shared/auth/jwt";
import {
  apiError,
  logger,
  REQUEST_ID_HEADER,
  resolveRequestId,
} from "@account-system/shared/http";

export const dynamic = "force-dynamic";

const JWKS_CONTENT_TYPE = "application/jwk-set+json; charset=utf-8";
const JWKS_CACHE_CONTROL = "public, max-age=300, stale-while-revalidate=60";

/**
 * RFC 7517 标准门户公钥发现端点（GET /.well-known/jwks.json）：
 * - 默认纯 HS256 模式严格返回 200 + {"keys":[]}（零对称密钥泄露）
 * - 非对称模式（EdDSA / RS256）返回当前及轮换旧公钥集（零私钥字段），直接输出标准 JWKS JSON 供下游 OIDC/JWKS 客户端直连
 */
export async function GET(request: Request): Promise<NextResponse> {
  const requestId = resolveRequestId(request);

  try {
    const jwks = await getPortalPublicJwks();
    return new NextResponse(JSON.stringify(jwks), {
      status: 200,
      headers: {
        "Content-Type": JWKS_CONTENT_TYPE,
        "Cache-Control": JWKS_CACHE_CONTROL,
        [REQUEST_ID_HEADER]: requestId,
      },
    });
  } catch (error) {
    logger.error(
      ".well-known/jwks.json",
      "门户 JWKS 公钥集导出失败",
      { error: error instanceof Error ? error.message : String(error) },
      requestId
    );
    return apiError({
      status: 500,
      code: "INTERNAL_ERROR",
      message: "公钥发现服务暂不可用",
      requestId,
    });
  }
}
