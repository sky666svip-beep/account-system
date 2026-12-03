"use client";

import * as React from "react";
import type { AdminRegistrationTrendPoint } from "@account-system/shared/types";
import { formatMessage } from "@/lib/i18n";
import { useLocale } from "@/components/layout/LocaleProvider";

interface RegistrationTrendChartProps {
  points: AdminRegistrationTrendPoint[];
}

const CHART_WIDTH = 720;
const CHART_HEIGHT = 210;
const MIN_PADDING_LEFT = 36;
const PADDING_RIGHT = 14;
const PADDING_TOP = 18;
const PADDING_BOTTOM = 30;

/** 零外部依赖轻量 SVG 近 14 日注册趋势柱状图（动态 Y 轴留白防大数裁切 + 键盘 focus-visible 焦框） */
export function RegistrationTrendChart({
  points,
}: RegistrationTrendChartProps) {
  const { locale, t } = useLocale();
  const numberLocale = locale === "en" ? "en-US" : "zh-CN";
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);

  const totalCount = React.useMemo(
    () => points.reduce((sum, item) => sum + item.count, 0),
    [points]
  );
  const maxCount = React.useMemo(
    () => Math.max(0, ...points.map((item) => item.count)),
    [points]
  );

  if (points.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-xs text-ink-secondary">
        {t.overview.trendEmpty}
      </div>
    );
  }

  const yMax = Math.max(4, Math.ceil(maxCount * 1.2));
  const yTicks = [0, Math.round(yMax / 2), yMax];
  // 按 Y 轴最大格式化刻度宽度动态扩充左侧留白，防止 5 位数以上增量被裁切
  const maxTickChars = Math.max(
    ...yTicks.map((tick) => tick.toLocaleString(numberLocale).length)
  );
  const paddingLeft = Math.max(MIN_PADDING_LEFT, maxTickChars * 7 + 16);

  const innerWidth = CHART_WIDTH - paddingLeft - PADDING_RIGHT;
  const innerHeight = CHART_HEIGHT - PADDING_TOP - PADDING_BOTTOM;
  const slotWidth = innerWidth / points.length;
  const barWidth = Math.max(12, Math.min(30, slotWidth * 0.56));

  const activePoint =
    activeIndex !== null ? points[activeIndex] ?? null : null;

  return (
    <div>
      {/* 顶部摘要与动态悬停读数条 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-ink-secondary tabular-mono">
          <span>
            {formatMessage(t.overview.trendTotal14d, {
              count: totalCount.toLocaleString(numberLocale),
            })}
          </span>
          <span className="text-hairline-strong" aria-hidden="true">
            |
          </span>
          <span>
            {formatMessage(t.overview.trendPeakDay, {
              count: maxCount.toLocaleString(numberLocale),
            })}
          </span>
        </div>

        <div className="flex h-6 items-center" aria-live="polite">
          {activePoint ? (
            <span className="inline-flex items-center gap-2 rounded border border-accent-border bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-text tabular-mono">
              <span>{activePoint.date}</span>
              <span>·</span>
              <span>
                {formatMessage(t.overview.trendTooltipCount, {
                  count: activePoint.count.toLocaleString(numberLocale),
                })}
              </span>
            </span>
          ) : (
            <span className="text-[11px] text-ink-secondary tabular-mono">
              {points[0]?.date} ~ {points[points.length - 1]?.date}
            </span>
          )}
        </div>
      </div>

      {/* 响应式 SVG 坐标网格柱状图 */}
      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          className="h-[210px] w-full min-w-[520px] select-none"
          role="img"
          aria-label={t.overview.trendTitle}
          onMouseLeave={() => setActiveIndex(null)}
        >
          {/* 水平参考线与 Y 轴等宽刻度 */}
          {yTicks.map((tick) => {
            const ratio = yMax === 0 ? 0 : tick / yMax;
            const y = PADDING_TOP + innerHeight * (1 - ratio);
            return (
              <g key={tick}>
                <line
                  x1={paddingLeft}
                  x2={CHART_WIDTH - PADDING_RIGHT}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeWidth="1"
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                />
                <text
                  x={paddingLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-ink-secondary text-[10px] tabular-mono"
                >
                  {tick.toLocaleString(numberLocale)}
                </text>
              </g>
            );
          })}

          {/* 14 日柱体与交互热区 */}
          {points.map((point, index) => {
            const slotX = paddingLeft + slotWidth * index;
            const xCenter = slotX + slotWidth / 2;
            const barHeight =
              point.count > 0
                ? Math.max(4, (point.count / yMax) * innerHeight)
                : 2;
            const y = PADDING_TOP + innerHeight - barHeight;
            const isActive = activeIndex === index;
            const shortDate = point.date.slice(5);
            const showXLabel =
              index === 0 ||
              index === points.length - 1 ||
              index % 2 === 0 ||
              isActive;

            return (
              <g
                key={point.date}
                tabIndex={0}
                role="button"
                aria-label={`${point.date}: ${point.count.toLocaleString(numberLocale)}`}
                className="group cursor-pointer focus:outline-none"
                onMouseEnter={() => setActiveIndex(index)}
                onFocus={() => setActiveIndex(index)}
                onBlur={() => setActiveIndex(null)}
              >
                {/* 隐形全高热区 + 键盘 focus-visible 清晰翡翠绿聚焦框 */}
                <rect
                  x={slotX + 1}
                  y={PADDING_TOP}
                  width={Math.max(0, slotWidth - 2)}
                  height={innerHeight}
                  rx={3}
                  fill="transparent"
                  className="stroke-transparent stroke-[1.5] transition-colors duration-150 group-focus-visible:stroke-accent"
                />

                {/* 柱体 */}
                <rect
                  x={xCenter - barWidth / 2}
                  y={y}
                  width={barWidth}
                  height={barHeight}
                  rx={2}
                  fill={
                    point.count === 0
                      ? "var(--border)"
                      : isActive
                        ? "var(--accent)"
                        : "var(--accent-solid)"
                  }
                  opacity={point.count === 0 ? 0.55 : isActive ? 1 : 0.82}
                />

                {/* 悬停或非零峰值时在柱顶显示等宽计数 */}
                {isActive || (point.count > 0 && point.count === maxCount) ? (
                  <text
                    x={xCenter}
                    y={Math.max(11, y - 5)}
                    textAnchor="middle"
                    className={
                      isActive
                        ? "fill-accent-text text-[10px] font-semibold tabular-mono"
                        : "fill-ink-secondary text-[10px] tabular-mono"
                    }
                  >
                    {point.count.toLocaleString(numberLocale)}
                  </text>
                ) : null}

                {/* X 轴日期标签 */}
                {showXLabel ? (
                  <text
                    x={xCenter}
                    y={CHART_HEIGHT - 8}
                    textAnchor="middle"
                    className={
                      isActive
                        ? "fill-ink text-[10px] font-medium tabular-mono"
                        : "fill-ink-secondary text-[10px] tabular-mono"
                    }
                  >
                    {shortDate}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
