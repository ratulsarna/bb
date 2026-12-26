export const PLUGIN_CATALOG_CATEGORY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u;

export const PLUGIN_CATALOG_CATEGORIES = [
  {
    id: "themes-and-appearance",
    displayName: "Themes & Appearance",
    description: "Personalize how bb looks and feels.",
  },
  {
    id: "thread-management",
    displayName: "Thread Management",
    description: "Find, identify, organize, or archive threads.",
  },
  {
    id: "thread-content",
    displayName: "Thread Content",
    description: "Change what people see or do inside an open thread.",
  },
  {
    id: "memory-and-context",
    displayName: "Memory & Context",
    description:
      "Control durable knowledge or standing context available to agents.",
  },
  {
    id: "security",
    displayName: "Security",
    description: "Protect credentials or prevent unsafe code.",
  },
  {
    id: "agents-and-providers",
    displayName: "Agents & Providers",
    description:
      "Add, choose, configure, route, or coordinate who runs a thread.",
  },
  {
    id: "environments",
    displayName: "Environments",
    description: "Create and manage the places where threads run.",
  },
  {
    id: "token-usage-and-limits",
    displayName: "Token Usage & Limits",
    description:
      "Understand or control token, context-window, and provider-quota use.",
  },
  {
    id: "notifications",
    displayName: "Notifications",
    description: "Know when work finished, failed, or needs attention.",
  },
  {
    id: "code-and-reviews",
    displayName: "Code & Reviews",
    description:
      "Work with repositories, builds, changes, pull requests, issues, and reviews.",
  },
  {
    id: "file-viewers-and-editors",
    displayName: "File Viewers & Editors",
    description: "Browse, open, preview, or edit files and document vaults.",
  },
  {
    id: "cloud-and-remote",
    displayName: "Environments & Cloud",
    description:
      "Create and manage where threads run, locally or in the cloud.",
  },
  {
    id: "command-line",
    displayName: "Command Line",
    description: "Work with shells and command-line programs inside bb.",
  },
  {
    id: "utilities",
    displayName: "Utilities",
    description: "Inspect or control the computers bb runs on.",
  },
  {
    id: "plugin-development",
    displayName: "Plugin Development",
    description:
      "Understand, inspect, build, or debug bb and its plugin surfaces.",
  },
  {
    id: "tasks-and-workflows",
    displayName: "Tasks & Workflows",
    description: "Plan, track, route, schedule, or automate work.",
  },
] as const;

const pluginCatalogCategoryById = new Map<
  string,
  (typeof PLUGIN_CATALOG_CATEGORIES)[number]
>(PLUGIN_CATALOG_CATEGORIES.map((category) => [category.id, category]));

export function pluginCatalogCategory(
  categoryId: string,
): (typeof PLUGIN_CATALOG_CATEGORIES)[number] | undefined {
  return pluginCatalogCategoryById.get(categoryId);
}
