/** UTF-8 BOM 标记，确保 Windows Excel 直接打开中文 CSV 不乱码 */
export const UTF8_BOM = "\uFEFF";

/** 默认流式导出最大行数保护上限 */
export const DEFAULT_EXPORT_MAX_ROWS = 50_000;
/** 默认每批分块拉取条数 */
export const DEFAULT_EXPORT_BATCH_SIZE = 500;

/**
 * OWASP CSV 公式注入特征匹配：
 * - 直接以 =、+、-、@、\t、\r 开头
 * - 或去前导空白/控制字符后以 =、+、-、@ 开头
 */
const CSV_FORMULA_INJECTION_PATTERN = /^(?:[=+\-@\t\r]|[\s\u0000-\u001f]+[=+\-@])/;
const RFC4180_NEEDS_QUOTING_PATTERN = /[",\r\n]/;

function stringifyCellValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

/**
 * 严格遵循 OWASP CSV Injection 防护与 RFC 4180 规范转义单个 CSV 单元格：
 * - 检测原始值或去前导空白后以 =、+、-、@、\t、\r 开头的内容，前置单引号 ' 中和公式执行
 * - 含逗号、双引号或换行符时使用双引号包裹并将内部双引号转义为 ""
 */
export function escapeCsvCell(value: unknown): string {
  const raw = stringifyCellValue(value);
  if (!raw) {
    return "";
  }

  const neutralized = CSV_FORMULA_INJECTION_PATTERN.test(raw) ? `'${raw}` : raw;
  if (RFC4180_NEEDS_QUOTING_PATTERN.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

/** 格式化单行 RFC 4180 CSV 记录（以 CRLF 结尾） */
export function formatCsvRow(cells: readonly unknown[]): string {
  return `${cells.map((cell) => escapeCsvCell(cell)).join(",")}\r\n`;
}

/** 格式化单行 JSON Lines（NDJSON）记录 */
export function formatJsonlLine(obj: unknown): string {
  return `${JSON.stringify(obj)}\n`;
}

/** 批处理拉取器可选的结构化返回形态（支持游标分页与显式 hasMore） */
export interface ExportBatchResult<T> {
  rows: readonly T[];
  nextCursor?: string | null;
  hasMore?: boolean;
}

export interface BatchedExportStreamOptions<T> {
  /** 分批数据拉取回调（支持直接返回数组或带 nextCursor/hasMore 的对象） */
  fetchBatch: (params: {
    cursor: string | null;
    offset: number;
    limit: number;
  }) => Promise<readonly T[] | ExportBatchResult<T>>;
  /** 单行序列化函数（通常搭配 formatCsvRow 或 formatJsonlLine） */
  formatRow: (row: T) => string;
  /** 可选首块内容（如 UTF8_BOM + formatCsvRow(headers)） */
  headerChunk?: string;
  /** 最大允许导出行数上限（默认 50,000） */
  maxRows?: number;
  /** 单批拉取行数（默认 500） */
  batchSize?: number;
  /** 流结束或被消费端取消时的可选统计回调 */
  onComplete?: (stats: {
    exportedRows: number;
    truncated: boolean;
    cancelled: boolean;
  }) => void;
}

function normalizeBatchResult<T>(
  raw: readonly T[] | ExportBatchResult<T>
): ExportBatchResult<T> {
  if (Array.isArray(raw)) {
    return { rows: raw };
  }
  return raw as ExportBatchResult<T>;
}

/**
 * 创建 O(1) 内存占用的分批流式导出 ReadableStream<Uint8Array>：
 * - 按下游背压惰性拉取每批数据，避免大表导出引发进程 OOM
 * - 强制受 maxRows 上限保护，支持消费端提前 cancel() 立即停止拉取
 */
export function createBatchedExportStream<T>(
  options: BatchedExportStreamOptions<T>
): ReadableStream<Uint8Array> {
  const maxRows = Math.max(
    1,
    Math.floor(options.maxRows ?? DEFAULT_EXPORT_MAX_ROWS)
  );
  const batchSize = Math.max(
    1,
    Math.floor(options.batchSize ?? DEFAULT_EXPORT_BATCH_SIZE)
  );
  const encoder = new TextEncoder();

  let headerEmitted = false;
  let exportedRows = 0;
  let offset = 0;
  let cursor: string | null = null;
  let cancelled = false;
  let completed = false;

  const notifyComplete = (truncated: boolean) => {
    if (completed) {
      return;
    }
    completed = true;
    options.onComplete?.({ exportedRows, truncated, cancelled });
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelled) {
        return;
      }

      if (!headerEmitted) {
        headerEmitted = true;
        if (options.headerChunk) {
          controller.enqueue(encoder.encode(options.headerChunk));
          return;
        }
      }

      const remaining = maxRows - exportedRows;
      if (remaining <= 0) {
        notifyComplete(true);
        controller.close();
        return;
      }

      const requestLimit = Math.min(batchSize, remaining);
      const batch = normalizeBatchResult(
        await options.fetchBatch({
          cursor,
          offset,
          limit: requestLimit,
        })
      );

      if (cancelled) {
        return;
      }

      const rows =
        batch.rows.length > remaining
          ? batch.rows.slice(0, remaining)
          : batch.rows;

      if (rows.length === 0) {
        notifyComplete(false);
        controller.close();
        return;
      }

      const chunkParts: string[] = [];
      for (const row of rows) {
        chunkParts.push(options.formatRow(row));
      }
      controller.enqueue(encoder.encode(chunkParts.join("")));

      exportedRows += rows.length;
      offset += rows.length;
      if (batch.nextCursor !== undefined) {
        cursor = batch.nextCursor;
      }

      const reachedMaxRows = exportedRows >= maxRows;
      const explicitlyDone = batch.hasMore === false;
      const cursorExhausted =
        batch.hasMore === undefined && batch.nextCursor === null;
      const shortBatch =
        batch.hasMore === undefined &&
        batch.nextCursor === undefined &&
        rows.length < requestLimit;

      if (reachedMaxRows || explicitlyDone || cursorExhausted || shortBatch) {
        const truncated =
          reachedMaxRows &&
          (batch.hasMore === true ||
            (batch.hasMore === undefined && batch.rows.length >= requestLimit));
        notifyComplete(truncated);
        controller.close();
      }
    },
    cancel() {
      cancelled = true;
      notifyComplete(false);
    },
  });
}
