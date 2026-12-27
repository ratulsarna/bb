import {
  APP_SURFACE_DESKTOP,
  APP_SURFACE_HEADER_NAME,
  APP_SURFACE_WEB,
  type RequestAppSurface,
} from "@bb/config/app-surface";
import { isInsideNativeShell } from "@/lib/native-shell";

const APP_SURFACE_MOBILE: RequestAppSurface = "mobile";

export function getAppSurface(): RequestAppSurface {
  if (typeof window !== "undefined" && window.bbDesktop !== undefined) {
    return APP_SURFACE_DESKTOP;
  }
  if (isInsideNativeShell()) {
    return APP_SURFACE_MOBILE;
  }
  return APP_SURFACE_WEB;
}

const REVALIDATED_API_GET_PATHS = new Set([
  "/api/v1/sidebar-bootstrap",
  "/api/v1/plugins/contributions",
  "/api/v1/plugins/shell-summary",
  "/api/v1/system/providers/catalog",
]);

function resolveRequestPathname(
  input: Parameters<typeof fetch>[0] | undefined,
): string | null {
  if (input === undefined) return null;
  if (input instanceof URL) return input.pathname;
  const rawUrl = typeof input === "string" ? input : input.url;
  try {
    return new URL(rawUrl, "http://localhost").pathname;
  } catch {
    return null;
  }
}

function resolveRequestMethod(
  input: Parameters<typeof fetch>[0] | undefined,
  init?: RequestInit,
): string {
  if (init?.method !== undefined) return init.method.toUpperCase();
  if (
    input !== undefined &&
    typeof input !== "string" &&
    !(input instanceof URL) &&
    typeof input.method === "string"
  ) {
    return input.method.toUpperCase();
  }
  return "GET";
}

function defaultRequestCacheMode(
  input: Parameters<typeof fetch>[0] | undefined,
  init?: RequestInit,
): RequestCache {
  const pathname = resolveRequestPathname(input);
  if (
    pathname !== null &&
    resolveRequestMethod(input, init) === "GET" &&
    REVALIDATED_API_GET_PATHS.has(pathname)
  ) {
    return "no-cache";
  }
  return "no-store";
}

export function appSurfaceRequestInit(
  init?: RequestInit,
  input?: Parameters<typeof fetch>[0],
): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set(APP_SURFACE_HEADER_NAME, getAppSurface());
  return {
    ...init,
    cache: init?.cache ?? defaultRequestCacheMode(input, init),
    headers,
  };
}

export function fetchWithAppSurface(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): ReturnType<typeof fetch> {
  return fetch(input, appSurfaceRequestInit(init, input));
}
