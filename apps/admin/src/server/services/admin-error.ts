import { DomainServiceError } from "@account-system/shared/http";

/** 管理后台领域服务异常（继承共享 DomainServiceError，由路由包装器自动转换为标准 ApiError） */
export class AdminServiceError extends DomainServiceError {
  constructor(
    status: number,
    code: string,
    message: string,
    options?: {
      fieldErrors?: Record<string, string>;
      retryAfterSeconds?: number;
    }
  ) {
    super(
      status,
      code,
      message,
      options?.fieldErrors,
      options?.retryAfterSeconds
    );
    this.name = "AdminServiceError";
  }
}
