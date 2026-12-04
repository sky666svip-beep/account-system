import { and, eq, gt, isNull, lt, or, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetSortOrder,
} from "@account-system/shared/pagination";
import { AdminServiceError } from "@/server/services/admin-error";

export interface DecodedTimestampCursor {
  date: Date;
  id: string;
}

/** 校验并解析 ISO-8601 时间戳游标值，非法日期一律抛 400 INVALID_CURSOR */
function parseCursorDateOrThrow(raw: unknown): Date {
  if (typeof raw !== "string") {
    throw new AdminServiceError(400, "INVALID_CURSOR", "游标时间戳值类型无效");
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new AdminServiceError(400, "INVALID_CURSOR", "游标时间戳格式无效");
  }
  return parsed;
}

/** 解码倒序时间戳通用游标（用于审计日志、管理员列表、Webhook 投递记录等按 createdAt DESC, id DESC 排序的列表） */
export function decodeTimestampDescCursor(
  rawCursor: string,
  sortBy = "createdAt"
): DecodedTimestampCursor {
  const decoded = decodeKeysetCursor(rawCursor, {
    sortBy,
    sortOrder: "desc",
  });
  if (!decoded.ok) {
    throw new AdminServiceError(400, "INVALID_CURSOR", decoded.reason);
  }
  return {
    date: parseCursorDateOrThrow(decoded.cursor.value),
    id: decoded.cursor.id,
  };
}

/** 生成 (createdAt DESC, id DESC) 稳定复合全序 Keyset 过滤条件 */
export function buildTimestampDescKeysetCondition(
  timeColumn: AnyPgColumn,
  idColumn: AnyPgColumn,
  cursor: DecodedTimestampCursor
): SQL {
  return or(
    lt(timeColumn, cursor.date),
    and(eq(timeColumn, cursor.date), lt(idColumn, cursor.id))
  )!;
}

/** 编码倒序时间戳通用游标 */
export function encodeTimestampDescCursor(
  createdAt: Date,
  id: string,
  sortBy = "createdAt"
): string {
  return encodeKeysetCursor({
    sortBy,
    sortOrder: "desc",
    value: createdAt,
    id,
  });
}

/** 为支持多列动态排序的列表构造严格全序 Keyset 过滤条件（妥善处理 nullable timestamp 的 NULLS LAST 语义） */
export function buildSortableKeysetCondition(params: {
  rawCursor: string;
  sortBy: "createdAt" | "lastLoginAt" | "loginCount";
  sortOrder: KeysetSortOrder;
  createdAtColumn: AnyPgColumn;
  lastLoginAtColumn: AnyPgColumn;
  loginCountColumn: AnyPgColumn;
  idColumn: AnyPgColumn;
}): SQL {
  const decoded = decodeKeysetCursor(params.rawCursor, {
    sortBy: params.sortBy,
    sortOrder: params.sortOrder,
  });
  if (!decoded.ok) {
    throw new AdminServiceError(400, "INVALID_CURSOR", decoded.reason);
  }

  const isAsc = params.sortOrder === "asc";
  const { value, id } = decoded.cursor;

  if (params.sortBy === "loginCount") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new AdminServiceError(400, "INVALID_CURSOR", "游标数值类型无效");
    }
    return isAsc
      ? or(
          gt(params.loginCountColumn, value),
          and(eq(params.loginCountColumn, value), gt(params.idColumn, id))
        )!
      : or(
          lt(params.loginCountColumn, value),
          and(eq(params.loginCountColumn, value), lt(params.idColumn, id))
        )!;
  }

  if (params.sortBy === "lastLoginAt") {
    // lastLoginAt 无论 ASC / DESC 均采用 NULLS LAST + id 次级排序：
    // 1) 若游标已进入 NULL 分区，仅需继续扫描剩余 NULL 行；
    // 2) 若游标位于非 NULL 分区，则扫描后续非 NULL 行以及全部 NULL 行。
    if (value === null) {
      return isAsc
        ? and(isNull(params.lastLoginAtColumn), gt(params.idColumn, id))!
        : and(isNull(params.lastLoginAtColumn), lt(params.idColumn, id))!;
    }
    const cursorDate = parseCursorDateOrThrow(value);
    return isAsc
      ? or(
          gt(params.lastLoginAtColumn, cursorDate),
          and(
            eq(params.lastLoginAtColumn, cursorDate),
            gt(params.idColumn, id)
          ),
          isNull(params.lastLoginAtColumn)
        )!
      : or(
          lt(params.lastLoginAtColumn, cursorDate),
          and(
            eq(params.lastLoginAtColumn, cursorDate),
            lt(params.idColumn, id)
          ),
          isNull(params.lastLoginAtColumn)
        )!;
  }

  const cursorDate = parseCursorDateOrThrow(value);
  return isAsc
    ? or(
        gt(params.createdAtColumn, cursorDate),
        and(eq(params.createdAtColumn, cursorDate), gt(params.idColumn, id))
      )!
    : or(
        lt(params.createdAtColumn, cursorDate),
        and(eq(params.createdAtColumn, cursorDate), lt(params.idColumn, id))
      )!;
}
