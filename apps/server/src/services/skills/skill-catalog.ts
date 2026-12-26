import type { LoggedWorkSessionDeps } from "../../types.js";
import {
  getPluginContributionsRevision,
  getPluginSkillRootContributions,
} from "../plugins/plugin-agent-contributions.js";
import { generatedSkillsRootPath } from "../plugins/plugin-commands-skill.js";
import {
  resolveSkillCatalogEntries,
  type DiscoveredPluginSkillRoot,
  type ProjectInjectedSkillSource,
  type ResolvedSkillCatalogEntry,
  type SharedInjectedSkillSource,
} from "./injected-skills.js";

interface ResolveSkillCatalogSourcesArgs {
  discoveredPluginSkillRoots?: readonly DiscoveredPluginSkillRoot[];
  pluginSkillSelections?: ReadonlyMap<string, ReadonlySet<string>>;
  projectSkillSources?: readonly ProjectInjectedSkillSource[];
  sharedSkillSources?: readonly SharedInjectedSkillSource[];
}

export async function resolveSkillCatalog(
  deps: Pick<LoggedWorkSessionDeps, "config" | "logger" | "skillTreeRegistry">,
  args: ResolveSkillCatalogSourcesArgs = {},
): Promise<ResolvedSkillCatalogEntry[]> {
  return resolveSkillCatalogEntries(deps.logger, {
    additionalSkillsRootPaths: [
      ...deps.config.inheritedSkillsRootPaths,
      generatedSkillsRootPath(deps.config.dataDir),
    ],
    dataDir: deps.config.dataDir,
    ...(args.discoveredPluginSkillRoots !== undefined
      ? { discoveredPluginSkillRoots: args.discoveredPluginSkillRoots }
      : {
          pluginCacheRevision: getPluginContributionsRevision(),
          pluginSkillRoots: getPluginSkillRootContributions(),
        }),
    ...(args.pluginSkillSelections !== undefined
      ? { pluginSkillSelections: args.pluginSkillSelections }
      : {}),
    ...(args.projectSkillSources !== undefined
      ? { projectSkillSources: args.projectSkillSources }
      : {}),
    ...(args.sharedSkillSources !== undefined
      ? { sharedSkillSources: args.sharedSkillSources }
      : {}),
    skillTreeRegistry: deps.skillTreeRegistry,
  });
}
