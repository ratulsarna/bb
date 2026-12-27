export const BB_DESKTOP_PAIR_SERVER_NOT_DEVICE_TARGET = "not_device_target";
export const BB_DESKTOP_MIN_ZOOM_PERCENT = 50;
export const BB_DESKTOP_MAX_ZOOM_PERCENT = 300;
export const BB_DESKTOP_MAX_FIND_TEXT_LENGTH = 1024;
export const BB_DESKTOP_MAX_FIND_TOP_OFFSET = 400;
export const BB_DESKTOP_BROWSER_MAX_URL_LENGTH = 4096;
export const BB_DESKTOP_BROWSER_MAX_TITLE_LENGTH = 1024;
export const BB_DESKTOP_BROWSER_MAX_FIND_TEXT_LENGTH = 1024;

export type BbDesktopConnectServersSkipReason =
  | "no-credential"
  | "plugin-disabled"
  | "not-paired"
  | "unauthorized"
  | "unavailable";

const CONNECT_SIGN_IN_LABELS: Partial<
  Record<BbDesktopConnectServersSkipReason, string>
> = {
  "no-credential": "Sign in to bb Connect…",
  unauthorized: "Sign in to bb Connect again…",
};

export function bbDesktopConnectSignInLabel(
  reason: BbDesktopConnectServersSkipReason | null,
): string | null {
  return reason === null ? null : (CONNECT_SIGN_IN_LABELS[reason] ?? null);
}

export interface BbDesktopBrowserViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BbDesktopBrowserViewportBounds {
  width: number;
  height: number;
}

interface ClampIntegerToRangeArgs {
  max: number;
  min: number;
  value: number;
}

interface ClampBbDesktopBrowserViewBoundsArgs {
  bounds: BbDesktopBrowserViewBounds;
  viewport: BbDesktopBrowserViewportBounds;
}

function clampIntegerToRange(args: ClampIntegerToRangeArgs): number {
  return Math.min(Math.max(args.value, args.min), args.max);
}

export function clampBbDesktopBrowserViewBounds(
  args: ClampBbDesktopBrowserViewBoundsArgs,
): BbDesktopBrowserViewBounds {
  const viewportRight = Math.max(0, Math.round(args.viewport.width));
  const viewportBottom = Math.max(0, Math.round(args.viewport.height));
  const x = clampIntegerToRange({
    value: args.bounds.x,
    min: 0,
    max: viewportRight,
  });
  const y = clampIntegerToRange({
    value: args.bounds.y,
    min: 0,
    max: viewportBottom,
  });
  const right = clampIntegerToRange({
    value: args.bounds.x + args.bounds.width,
    min: x,
    max: viewportRight,
  });
  const bottom = clampIntegerToRange({
    value: args.bounds.y + args.bounds.height,
    min: y,
    max: viewportBottom,
  });

  return {
    x,
    y,
    width: right - x,
    height: bottom - y,
  };
}
