import { cn } from "@account-system/shared/utils";

export interface AdminBrandMarkProps {
  className?: string;
  size?: number;
}

/** 瑞士极简管理后台专属几何徽标（A 字结构 + 翡翠绿权限节点，与门户徽标清晰区分） */
export function AdminBrandMark({ className, size = 32 }: AdminBrandMarkProps) {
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
        className="fill-primary-bg stroke-accent-border"
        strokeWidth="1.2"
      />
      <path
        d="M9.5 22L15.2 10H16.8L22.5 22"
        className="stroke-primary-fg"
        strokeWidth="2.1"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <path
        d="M12.2 17.5H19.8"
        className="stroke-primary-fg"
        strokeWidth="2"
        strokeLinecap="square"
      />
      <rect
        x="21.5"
        y="6.5"
        width="4"
        height="4"
        rx="1"
        className="fill-accent"
      />
    </svg>
  );
}
