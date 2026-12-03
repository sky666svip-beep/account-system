import * as React from "react";
import { Globe, Monitor, Smartphone, Tablet } from "lucide-react";
import type { DeviceType } from "../types";
import { cn } from "../utils";

export interface DeviceIconProps {
  deviceType: DeviceType;
  className?: string;
}

const DEVICE_ICON_MAP: Record<
  DeviceType,
  React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
> = {
  desktop: Monitor,
  mobile: Smartphone,
  tablet: Tablet,
  unknown: Globe,
};

/** 终端设备类型图标（门户与管理后台活跃会话表共用） */
export function DeviceIcon({ deviceType, className }: DeviceIconProps) {
  const Icon = DEVICE_ICON_MAP[deviceType] ?? Globe;
  return (
    <Icon
      className={cn("h-4 w-4 shrink-0 text-ink-secondary", className)}
      aria-hidden={true}
    />
  );
}
