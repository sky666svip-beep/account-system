/** 统一业务领域异常基类（门户与管理后台各领域异常均继承此类，由 handleApiError 自动映射） */
export class DomainServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>,
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "DomainServiceError";
  }
}

/** API 边界校验异常（JSON 语法错误、请求体超限、Zod 参数校验失败等） */
export class ApiBoundaryError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "ApiBoundaryError";
  }
}
