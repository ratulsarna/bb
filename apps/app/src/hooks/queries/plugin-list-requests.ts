import {
  parsePluginShellSummaryResponse,
  toPluginShellSummary,
} from "@bb/server-contract/plugin-shell-helpers";
import type { PluginShellSummary } from "@bb/server-contract/plugin-shell";
import type { InstalledPlugin } from "@bb/server-contract";
import { request } from "@/lib/api";
import { appSurfaceRequestInit } from "@/lib/app-surface";
import { asHttpError } from "@/lib/http-error";
import { createPluginsClient } from "./plugin-client";

type FetchLike = typeof fetch;

const PLUGIN_SHELL_SUMMARY_PATH = "/api/v1/plugins/shell-summary";

export async function fetchInstalledPlugins(
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<InstalledPlugin[]> {
  return (await createPluginsClient(fetchImpl).list({ signal })).plugins;
}

export async function fetchPluginShellSummary(
  fetchImpl: FetchLike,
  signal?: AbortSignal,
): Promise<PluginShellSummary[]> {
  try {
    const body = await request<unknown>(
      fetchImpl.call(
        globalThis,
        PLUGIN_SHELL_SUMMARY_PATH,
        appSurfaceRequestInit({ signal }),
      ),
    );
    const parsed = parsePluginShellSummaryResponse(body);
    if (parsed === null) {
      throw new Error("Invalid plugin shell summary response");
    }
    return parsed.plugins;
  } catch (error) {
    if (asHttpError(error)?.status !== 404) throw error;
  }
  return (await fetchInstalledPlugins(fetchImpl, signal)).map(
    toPluginShellSummary,
  );
}
