export const GIT_PLUGIN_ID = "bb--git";
export const CORE_PLUGIN_ID = "bb--core";

export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/u;

export function isPluginId(value: string): boolean {
  return PLUGIN_ID_PATTERN.test(value);
}

export const CORE_PLUGIN_DIRECTORIES = {
  npmPackages: "npm",
  cache: "cache",
  runtime: "runtime",
  stateSnapshots: "snapshots",
} as const;

const coreOwnedPluginDirectoryNames: ReadonlySet<string> = new Set(
  Object.values(CORE_PLUGIN_DIRECTORIES),
);

export function derivePluginId(packageName: string): string {
  const base = packageName.includes("/")
    ? (packageName.split("/").at(-1) ?? packageName)
    : packageName;
  const id = base
    .replace(/^bb-plugin-/, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "");
  if (id.length === 0) {
    throw new Error(
      `cannot derive a plugin id from package name "${packageName}"`,
    );
  }
  if (coreOwnedPluginDirectoryNames.has(id)) {
    throw new Error(
      `package name "${packageName}" gives plugin id "${id}", which bb reserves for its own folders under plugins/; rename the package`,
    );
  }
  return id;
}

export const RETIRED_PLUGIN_SUCCESSORS: Readonly<Record<string, string>> = {
  "bb--provider-acp-next": "provider-acp",
};

export function pathWithRetiredPluginIdsReplaced(
  pathname: string,
): string | null {
  let replaced = false;
  const next = pathname
    .split("/")
    .map((segment) => {
      const successor = Object.hasOwn(RETIRED_PLUGIN_SUCCESSORS, segment)
        ? RETIRED_PLUGIN_SUCCESSORS[segment]
        : undefined;
      if (successor === undefined) return segment;
      replaced = true;
      return successor;
    })
    .join("/");
  return replaced ? next : null;
}
