export const experimentKeys = [
  "compactExpiredCache",
  "serverMove",
  "performanceDiagnostics",
  "pluginUpdates",
  "serverRoutes",
  "inlineVisEmbedAssets",
  "replyToThreads",
  "bbHarness",
  "mcpGateway",
  "sidebarPagination",
] as const;
export type ExperimentKey = (typeof experimentKeys)[number];
export type Experiments = Record<ExperimentKey, boolean>;
export type ExperimentUpdates = Partial<Experiments>;

const experimentKeySet: ReadonlySet<string> = new Set(experimentKeys);

export function isExperimentKey(value: string): value is ExperimentKey {
  return experimentKeySet.has(value);
}

export const defaultExperiments: Experiments = {
  compactExpiredCache: false,
  serverMove: false,
  performanceDiagnostics: false,
  pluginUpdates: false,
  serverRoutes: false,
  inlineVisEmbedAssets: false,
  replyToThreads: false,
  bbHarness: false,
  mcpGateway: false,
  sidebarPagination: false,
};

export const earlyAdopterExperiments: Experiments = {
  compactExpiredCache: true,
  serverMove: false,
  performanceDiagnostics: false,
  pluginUpdates: true,
  serverRoutes: true,
  inlineVisEmbedAssets: true,
  replyToThreads: true,
  bbHarness: true,
  mcpGateway: true,
  sidebarPagination: true,
};
