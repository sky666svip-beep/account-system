import { cn } from "../utils";

export interface BrandMarkProps {
  className?: string;
  size?: number;
}

/** 瑞士极简几何品牌徽标（纯矢量 SVG，无 Emoji） */
export function BrandMark({ className, size = 32 }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="6"
        className="fill-primary-bg stroke-hairline-strong"
        strokeWidth="1"
      />
      {/* 瑞士十字坐标几何构图 + 翡翠绿节点 */}
      <path
        d="M9 22V10H16.5C19.5376 10 22 12.4624 22 15.5C22 18.5376 19.5376 21 16.5 21H12.5"
        className="stroke-primary-fg"
        strokeWidth="2.2"
        strokeLinecap="square"
      />
      <rect
        x="19"
        y="19"
        width="4.5"
        height="4.5"
        rx="1"
        className="fill-accent"
      />
    </svg>
  );
}
