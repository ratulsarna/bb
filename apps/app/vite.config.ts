import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { bundleStats } from "./vite-bundle-stats.js";
import { splitPrefetch } from "./vite-split-prefetch.js";
import { routeModulePreload } from "./vite-route-modulepreload.js";
import { fontPreload } from "./vite-font-preload.js";
import { sharedUiEnvSeam } from "./vite-shared-ui-seam.js";
import { cachedReactCompiler } from "./vite-react-compiler.js";
import { journeyChunkGroups } from "./vite-journey-chunks.js";
import { pluginZodRuntime } from "./vite-plugin-zod-runtime.js";
import { corePluginSdkApp } from "./vite-core-plugin-sdk-app.js";

const appDir = dirname(fileURLToPath(import.meta.url));

const NON_MARKDOWN_SETTINGS_ENTRIES = [
  "src/views/SettingsView.tsx",
  "src/components/settings/GeneralSettingsTab.tsx",
  "src/components/settings/AppearanceSettingsTab.tsx",
  "src/components/settings/FilesSettingsTab.tsx",
  "src/components/settings/ExperimentsSettingsTab.tsx",
  "src/components/settings/ProvidersSettingsSection.tsx",
  "src/components/settings/AiServicesSettingsSection.tsx",
  "src/components/settings/KeyboardSettingsSection.tsx",
  "src/components/settings/BrowserSettingsSection.tsx",
  "src/components/settings/ProjectsSettingsSection.tsx",
  "src/components/settings/MachinesSettingsSection.tsx",
  "src/components/settings/MachineAccessSettings.tsx",
  "src/components/settings/MachineEnvironmentSettings.tsx",
  "src/components/settings/MobileAppSection.tsx",
  "src/components/settings/DevicesSettingsSection.tsx",
  "src/components/settings/MarketplacesSettingsSection.tsx",
  "src/components/settings/CommunitySettingsSection.tsx",
  "src/components/settings/ArchivedThreadsSettingsSection.tsx",
  "src/components/plugin/PluginSettings.tsx",
] as const;

const MARKDOWN_SETTINGS_AND_DETAIL_ENTRIES = [
  "src/views/PluginDetailPaneView.tsx",
  "src/components/settings/UpdatesSettingsSection.tsx",
] as const;

const SETTINGS_AND_DETAIL_ENTRIES = [
  ...NON_MARKDOWN_SETTINGS_ENTRIES,
  ...MARKDOWN_SETTINGS_AND_DETAIL_ENTRIES,
] as const;

const SETTINGS_AND_TOOLS_ENTRIES = [
  ...SETTINGS_AND_DETAIL_ENTRIES,
  "src/views/ToolsView.tsx",
  "src/components/plugin/PluginsOverview.tsx",
] as const;

export const sharedViteConfig = {
  plugins: [
    pluginZodRuntime(),
    corePluginSdkApp(),
    sharedUiEnvSeam(),
    react(),
    cachedReactCompiler(),
    tailwindcss(),
    bundleStats(),
    fontPreload(),
    routeModulePreload("src/views/SplitWorkspaceRoute.tsx"),
    splitPrefetch({
      "markdown-html": "src/components/ui/markdown-html.tsx",
      "queued-messages-list":
        "src/components/promptbox/banner/QueuedMessagesList.tsx",
    }),
  ],
  cacheDir: "node_modules/.vite/app",
  build: {
    reportCompressedSize: false,
    assetsInlineLimit: (filePath) =>
      filePath.includes("/workspace-open-target-icons/") ? false : undefined,
    rolldownOptions: {
      output: {
        advancedChunks: {
          groups: [
            {
              name: "boot-vendor",
              test: /node_modules/,
              tags: ["$initial"],
              priority: 2,
              minSize: 12 * 1024,
            },
            {
              name: "boot-app",
              tags: ["$initial"],
              priority: 1,
              minSize: 12 * 1024,
            },
            ...journeyChunkGroups(appDir, [
              {
                name: "workspace-route-shared",
                entries: ["src/views/SplitWorkspaceRoute.tsx"],
                sharedWith: SETTINGS_AND_DETAIL_ENTRIES,
              },
              {
                name: "workspace-panel-shared",
                entries: ["src/views/SplitWorkspaceRoute.tsx"],
                sharedWith: [
                  "src/views/ToolsView.tsx",
                  "src/components/plugin/PluginsOverview.tsx",
                ],
              },
              {
                name: "workspace-route",
                entries: ["src/views/SplitWorkspaceRoute.tsx"],
              },
              {
                name: "plugin-frontend-shared",
                entries: ["src/lib/plugin-frontend.ts"],
                sharedWith: SETTINGS_AND_DETAIL_ENTRIES,
              },
              {
                name: "plugin-frontend-tools-shared",
                entries: ["src/lib/plugin-frontend.ts"],
                sharedWith: [
                  "src/views/ToolsView.tsx",
                  "src/components/plugin/PluginsOverview.tsx",
                ],
              },
              {
                name: "plugin-frontend",
                entries: ["src/lib/plugin-frontend.ts"],
              },
              {
                name: "thread-and-compose-shared",
                entries: [
                  "src/views/thread-detail/ThreadDetailView.tsx",
                  "src/views/RootComposeView.tsx",
                ],
                sharedWith: [
                  ...SETTINGS_AND_DETAIL_ENTRIES,
                  "src/components/plugin/PluginsOverview.tsx",
                ],
              },
              {
                name: "panel-layout-shared",
                entries: [
                  "src/views/thread-detail/ThreadDetailView.tsx",
                  "src/views/RootComposeView.tsx",
                ],
                sharedWith: ["src/views/ToolsView.tsx"],
              },
              {
                name: "thread-and-compose",
                entries: [
                  "src/views/thread-detail/ThreadDetailView.tsx",
                  "src/views/RootComposeView.tsx",
                ],
              },
              {
                name: "image-lightbox-shared",
                entries: ["src/components/plugin/plugin-sdk-thread-members.ts"],
                sharedWith: ["src/views/PluginDetailPaneView.tsx"],
              },
              {
                name: "plugin-sdk-thread-members",
                entries: ["src/components/plugin/plugin-sdk-thread-members.ts"],
              },
              {
                name: "thread-detail-shared",
                entries: ["src/views/thread-detail/ThreadDetailView.tsx"],
                sharedWith: [
                  ...NON_MARKDOWN_SETTINGS_ENTRIES,
                  "src/views/ToolsView.tsx",
                  "src/components/plugin/PluginsOverview.tsx",
                ],
              },
              {
                name: "markdown-shared",
                entries: ["src/views/thread-detail/ThreadDetailView.tsx"],
                sharedWith: MARKDOWN_SETTINGS_AND_DETAIL_ENTRIES,
              },
              {
                name: "thread-detail",
                entries: ["src/views/thread-detail/ThreadDetailView.tsx"],
              },
              {
                name: "root-compose-shared",
                entries: ["src/views/RootComposeView.tsx"],
                sharedWith: SETTINGS_AND_TOOLS_ENTRIES,
              },
              {
                name: "root-compose",
                entries: ["src/views/RootComposeView.tsx"],
              },
            ]),
          ],
        },
      },
    },
  },
  optimizeDeps: {
    include: ["@xterm/addon-fit", "@xterm/addon-web-links", "@xterm/xterm"],
  },
  resolve: {
    conditions: ["source"],
    alias: {
      "@": resolve(appDir, "./src"),
    },
  },
} satisfies UserConfig;

export default defineConfig(sharedViteConfig);
