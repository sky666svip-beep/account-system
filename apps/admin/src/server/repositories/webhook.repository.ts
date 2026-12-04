import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db, ensureDatabaseReady } from "@account-system/shared/db";
import {
  webhookDeliveries,
  webhookEndpoints,
} from "@account-system/shared/db/schema";
import type {
  WebhookDeliveryItem,
  WebhookDeliveryListResult,
  WebhookDeliveryStatus,
  WebhookEndpointItem,
  WebhookEndpointListResult,
  WebhookEndpointStatus,
  WebhookEventType,
} from "@account-system/shared/types";
import {
  parseWebhookEvents,
  type AdminWebhookDeliveryListQueryInput,
} from "@account-system/shared/validations";
import {
  buildTimestampDescKeysetCondition,
  decodeTimestampDescCursor,
  encodeTimestampDescCursor,
} from "@/server/repositories/keyset-helper";

/** 显式安全列投影：常规查询绝不返回 secretEncrypted 密文字段 */
const SAFE_WEBHOOK_ENDPOINT_COLUMNS = {
  id: webhookEndpoints.id,
  name: webhookEndpoints.name,
  url: webhookEndpoints.url,
  secretPrefix: webhookEndpoints.secretPrefix,
  events: webhookEndpoints.events,
  status: webhookEndpoints.status,
  description: webhookEndpoints.description,
  timeoutMs: webhookEndpoints.timeoutMs,
  maxRetries: webhookEndpoints.maxRetries,
  createdBy: webhookEndpoints.createdBy,
  createdAt: webhookEndpoints.createdAt,
  updatedAt: webhookEndpoints.updatedAt,
};

type SafeWebhookEndpointRow = {
  id: string;
  name: string;
  url: string;
  secretPrefix: string;
  events: string;
  status: WebhookEndpointStatus;
  description: string;
  timeoutMs: number;
  maxRetries: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type WebhookDeliveryRow = {
  id: string;
  endpointId: string;
  endpointName?: string | null;
  eventId: string;
  eventType: WebhookEventType;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date | null;
  lastHttpStatus: number | null;
  lastError: string;
  lastDurationMs: number | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toWebhookEndpointItem(
  row: SafeWebhookEndpointRow
): WebhookEndpointItem {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    secretPrefix: row.secretPrefix,
    events: parseWebhookEvents(row.events),
    status: row.status,
    description: row.description,
    timeoutMs: row.timeoutMs,
    maxRetries: row.maxRetries,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toWebhookDeliveryItem(
  row: WebhookDeliveryRow,
  fallbackEndpointName?: string
): WebhookDeliveryItem {
  const endpointName = row.endpointName ?? fallbackEndpointName;
  return {
    id: row.id,
    endpointId: row.endpointId,
    ...(endpointName !== undefined ? { endpointName } : {}),
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
    lastHttpStatus: row.lastHttpStatus,
    lastError: row.lastError,
    lastDurationMs: row.lastDurationMs,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Webhook 端点与投递记录数据访问层 */
export const webhookRepository = {
  /** 查询全部 Webhook 端点列表（按创建时间倒序，脱敏无密文） */
  async listEndpoints(): Promise<WebhookEndpointListResult> {
    await ensureDatabaseReady();

    const rows = await db
      .select(SAFE_WEBHOOK_ENDPOINT_COLUMNS)
      .from(webhookEndpoints)
      .orderBy(desc(webhookEndpoints.createdAt), desc(webhookEndpoints.id));

    const endpoints = rows.map(toWebhookEndpointItem);
    return {
      endpoints,
      total: endpoints.length,
    };
  },

  /** 按 ID 查询单个脱敏 Webhook 端点 */
  async findEndpointById(
    webhookId: string
  ): Promise<WebhookEndpointItem | null> {
    await ensureDatabaseReady();

    const [row] = await db
      .select(SAFE_WEBHOOK_ENDPOINT_COLUMNS)
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, webhookId))
      .limit(1);

    return row ? toWebhookEndpointItem(row) : null;
  },

  /** 创建 Webhook 端点（AES-256-GCM 密文落库，返回脱敏端点契约） */
  async createEndpoint(params: {
    name: string;
    url: string;
    secretEncrypted: string;
    secretPrefix: string;
    events: readonly string[];
    status: WebhookEndpointStatus;
    description: string;
    timeoutMs: number;
    maxRetries: number;
    createdBy: string | null;
  }): Promise<WebhookEndpointItem> {
    await ensureDatabaseReady();
    const now = new Date();

    const [created] = await db
      .insert(webhookEndpoints)
      .values({
        id: uuidv7(),
        name: params.name.trim(),
        url: params.url.trim(),
        secretEncrypted: params.secretEncrypted,
        secretPrefix: params.secretPrefix,
        events: JSON.stringify(params.events),
        status: params.status,
        description: params.description.trim(),
        timeoutMs: params.timeoutMs,
        maxRetries: params.maxRetries,
        createdBy: params.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning(SAFE_WEBHOOK_ENDPOINT_COLUMNS);

    return toWebhookEndpointItem(created);
  },

  /** 更新 Webhook 端点配置（支持选择性同步轮换加密密钥） */
  async updateEndpoint(
    webhookId: string,
    fields: {
      name?: string;
      url?: string;
      events?: readonly string[];
      description?: string;
      status?: WebhookEndpointStatus;
      timeoutMs?: number;
      maxRetries?: number;
      secretEncrypted?: string;
      secretPrefix?: string;
    }
  ): Promise<WebhookEndpointItem | null> {
    await ensureDatabaseReady();

    const updateSet: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    if (fields.name !== undefined) {
      updateSet.name = fields.name.trim();
    }
    if (fields.url !== undefined) {
      updateSet.url = fields.url.trim();
    }
    if (fields.events !== undefined) {
      updateSet.events = JSON.stringify(fields.events);
    }
    if (fields.description !== undefined) {
      updateSet.description = fields.description.trim();
    }
    if (fields.status !== undefined) {
      updateSet.status = fields.status;
    }
    if (fields.timeoutMs !== undefined) {
      updateSet.timeoutMs = fields.timeoutMs;
    }
    if (fields.maxRetries !== undefined) {
      updateSet.maxRetries = fields.maxRetries;
    }
    if (fields.secretEncrypted !== undefined) {
      updateSet.secretEncrypted = fields.secretEncrypted;
    }
    if (fields.secretPrefix !== undefined) {
      updateSet.secretPrefix = fields.secretPrefix;
    }

    const [updated] = await db
      .update(webhookEndpoints)
      .set(updateSet)
      .where(eq(webhookEndpoints.id, webhookId))
      .returning(SAFE_WEBHOOK_ENDPOINT_COLUMNS);

    return updated ? toWebhookEndpointItem(updated) : null;
  },

  /** 轮换并覆写 Webhook 端点加密密钥与脱敏前缀 */
  async rotateEndpointSecret(
    webhookId: string,
    secretEncrypted: string,
    secretPrefix: string
  ): Promise<WebhookEndpointItem | null> {
    return this.updateEndpoint(webhookId, {
      secretEncrypted,
      secretPrefix,
    });
  },

  /** 删除 Webhook 端点（外键级联删除全部关联投递记录） */
  async deleteEndpoint(webhookId: string): Promise<WebhookEndpointItem | null> {
    await ensureDatabaseReady();

    const [deleted] = await db
      .delete(webhookEndpoints)
      .where(eq(webhookEndpoints.id, webhookId))
      .returning(SAFE_WEBHOOK_ENDPOINT_COLUMNS);

    return deleted ? toWebhookEndpointItem(deleted) : null;
  },

  /** 按端点分页查询 Webhook 投递记录（支持 status/eventType 筛选与 Keyset 游标分页） */
  async listDeliveriesByEndpoint(
    endpointId: string,
    endpointName: string,
    query: AdminWebhookDeliveryListQueryInput
  ): Promise<WebhookDeliveryListResult> {
    await ensureDatabaseReady();

    const conditions: SQL[] = [eq(webhookDeliveries.endpointId, endpointId)];
    if (query.status !== "all") {
      conditions.push(eq(webhookDeliveries.status, query.status));
    }
    if (query.eventType) {
      conditions.push(eq(webhookDeliveries.eventType, query.eventType));
    }

    const filterWhereClause = and(...conditions);
    const dataConditions = [...conditions];
    const hasCursor = Boolean(query.cursor);

    if (query.cursor) {
      const decodedCursor = decodeTimestampDescCursor(query.cursor);
      dataConditions.push(
        buildTimestampDescKeysetCondition(
          webhookDeliveries.createdAt,
          webhookDeliveries.id,
          decodedCursor
        )
      );
    }

    const dataWhereClause = and(...dataConditions);

    const baseDataQuery = db
      .select({
        id: webhookDeliveries.id,
        endpointId: webhookDeliveries.endpointId,
        eventId: webhookDeliveries.eventId,
        eventType: webhookDeliveries.eventType,
        status: webhookDeliveries.status,
        attemptCount: webhookDeliveries.attemptCount,
        maxAttempts: webhookDeliveries.maxAttempts,
        nextAttemptAt: webhookDeliveries.nextAttemptAt,
        lastHttpStatus: webhookDeliveries.lastHttpStatus,
        lastError: webhookDeliveries.lastError,
        lastDurationMs: webhookDeliveries.lastDurationMs,
        deliveredAt: webhookDeliveries.deliveredAt,
        createdAt: webhookDeliveries.createdAt,
        updatedAt: webhookDeliveries.updatedAt,
      })
      .from(webhookDeliveries)
      .where(dataWhereClause)
      .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
      .limit(query.limit + 1);

    const [countResult, fetchedRows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhookDeliveries)
        .where(filterWhereClause),
      hasCursor ? baseDataQuery : baseDataQuery.offset(query.offset),
    ]);

    const total = Number(countResult[0]?.count ?? 0);
    const hasMore = fetchedRows.length > query.limit;
    const rows = hasMore ? fetchedRows.slice(0, query.limit) : fetchedRows;
    const deliveries = rows.map((row) =>
      toWebhookDeliveryItem(row, endpointName)
    );
    const lastRow = rows[rows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeTimestampDescCursor(lastRow.createdAt, lastRow.id)
        : null;

    return {
      deliveries,
      total,
      limit: query.limit,
      offset: hasCursor ? 0 : query.offset,
      hasMore,
      nextCursor,
    };
  },

  /** 按投递记录 ID 查询单条投递详情（附带端点名称） */
  async findDeliveryById(
    deliveryId: string
  ): Promise<WebhookDeliveryItem | null> {
    await ensureDatabaseReady();

    const [row] = await db
      .select({
        id: webhookDeliveries.id,
        endpointId: webhookDeliveries.endpointId,
        endpointName: webhookEndpoints.name,
        eventId: webhookDeliveries.eventId,
        eventType: webhookDeliveries.eventType,
        status: webhookDeliveries.status,
        attemptCount: webhookDeliveries.attemptCount,
        maxAttempts: webhookDeliveries.maxAttempts,
        nextAttemptAt: webhookDeliveries.nextAttemptAt,
        lastHttpStatus: webhookDeliveries.lastHttpStatus,
        lastError: webhookDeliveries.lastError,
        lastDurationMs: webhookDeliveries.lastDurationMs,
        deliveredAt: webhookDeliveries.deliveredAt,
        createdAt: webhookDeliveries.createdAt,
        updatedAt: webhookDeliveries.updatedAt,
      })
      .from(webhookDeliveries)
      .leftJoin(
        webhookEndpoints,
        eq(webhookDeliveries.endpointId, webhookEndpoints.id)
      )
      .where(eq(webhookDeliveries.id, deliveryId))
      .limit(1);

    return row ? toWebhookDeliveryItem(row) : null;
  },
};
