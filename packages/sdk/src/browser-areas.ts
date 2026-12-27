import { mobileAppDownloads } from "@bb/domain/mobile-app";
import type { PromptInput } from "@bb/domain";
import type { SkillSummary, UiPreferenceResponse } from "@bb/server-contract";
import type {
  BbSdk,
  BbSdkAreas,
  CreateBbSdkArgs,
  CreateBbSdkWithGuideArgs,
} from "./core.js";
import { createDesktopBrowsersArea } from "./areas/desktop-browsers.js";
import { createFilesArea } from "./areas/files.js";
import { createPromptHistoryArea } from "./areas/prompt-history.js";
import { createProvidersArea } from "./areas/providers.js";
import { createServerArea } from "./areas/server.js";
import { createStatusArea } from "./areas/status.js";
import { createTerminalsArea } from "./areas/terminals.js";
import { createThemeArea } from "./areas/theme.js";
import {
  booleanQueryValue,
  decimalQueryValue,
  readExecutionOptions,
  signalRequestArgs,
} from "./areas/common.js";
import { createBbRealtimeClient } from "./realtime-client.js";
import type { ExperimentalAccessArea } from "./areas/access.js";
import type { EnvironmentsArea } from "./areas/environments.js";
import type { HostsArea } from "./areas/hosts.js";
import type { PluginsArea } from "./areas/plugins.js";
import type { ProjectsArea } from "./areas/projects.js";
import type { SkillsArea } from "./areas/skills.js";
import type { SystemArea } from "./areas/system.js";
import type { ThreadSectionsArea } from "./areas/thread-sections.js";
import type { ThreadsArea } from "./areas/threads.js";

type LazyAreaShape<T> = {
  readonly [K in keyof T]: T[K] extends (...args: never[]) => unknown
    ? true
    : LazyAreaShape<T[K]>;
};

type LazyAreaOverrides<T> = {
  readonly [K in keyof T]?: T[K] extends (...args: never[]) => unknown
    ? T[K]
    : LazyAreaOverrides<T[K]>;
};

const ACCESS_AREA_SHAPE: LazyAreaShape<ExperimentalAccessArea> = {
  session: true,
  createPairing: true,
  redeemPairing: true,
  pairDevice: true,
  listCredentials: true,
  revokeCredential: true,
  signOut: true,
  setRequireSignIn: true,
};

const ENVIRONMENTS_AREA_SHAPE: LazyAreaShape<EnvironmentsArea> = {
  archiveThreads: true,
  commit: true,
  list: true,
  listProviders: true,
  experimental_create: true,
  experimental_cleanup: true,
  delete: true,
  get: true,
  experimental_repos: true,
  paths: true,
  update: true,
};

const RETIRED_ENVIRONMENT_KEYS: readonly string[] = [
  "status",
  "diff",
  "diffFiles",
  "diffPatch",
  "diffFile",
  "diffBranches",
  "experimental_diffViewed",
  "experimental_markDiffViewed",
  "experimental_clearDiffViewed",
  "pullRequest",
  "markPullRequestReady",
  "markPullRequestDraft",
  "mergePullRequest",
];

const HOSTS_AREA_SHAPE: LazyAreaShape<HostsArea> = {
  experimental_create: true,
  experimental_getEnrollmentCommand: true,
  experimental_reconnect: true,
  createJoinCode: true,
  delete: true,
  experimental_deleteOldServerCopy: true,
  directory: true,
  experimental_discoverRepos: true,
  get: true,
  cloneDefaultPath: true,
  installProviderCli: true,
  experimental_startProviderCliInstall: true,
  experimental_providerCliInstallJobs: {
    list: true,
    get: true,
    wait: true,
  },
  list: true,
  experimental_listProviders: true,
  pathsExist: true,
  pickFolder: true,
  providerCliStatus: true,
  experimental_resume: true,
  experimental_retryCleanup: true,
  retryUpdate: true,
  experimental_reconcile: true,
  experimental_suspend: true,
  update: true,
};

const PLUGINS_AREA_SHAPE: LazyAreaShape<PluginsArea> = {
  applyUpdate: true,
  experimental_startUpdate: true,
  experimental_updateJobs: {
    get: true,
    list: true,
  },
  experimental_discoverRpc: true,
  callRpc: true,
  checkUpdates: true,
  experimental_getSafeMode: true,
  experimental_setSafeMode: true,
  experimental_pruneCache: true,
  catalog: {
    install: true,
    startInstall: true,
    installPlan: true,
    search: true,
    status: true,
  },
  marketplaces: {
    add: true,
    list: true,
    refresh: true,
    remove: true,
    setEnabled: true,
  },
  disable: true,
  enable: true,
  getSettings: true,
  getSource: true,
  install: true,
  startInstall: true,
  installJobs: {
    cancel: true,
    get: true,
    list: true,
  },
  list: true,
  listUpdateResults: true,
  reload: true,
  remove: true,
  token: true,
  updateSettings: true,
};

const PROJECTS_AREA_SHAPE: LazyAreaShape<ProjectsArea> = {
  attachments: {
    copy: true,
    read: true,
    upload: true,
  },
  branches: true,
  commands: true,
  create: true,
  delete: true,
  defaultExecutionOptions: true,
  newThreadExecution: true,
  fileContent: true,
  files: true,
  machineEnvironment: true,
  replaceMachineEnvironment: true,
  setMachineEnvironmentVariable: true,
  deleteMachineEnvironmentVariable: true,
  get: true,
  list: true,
  paths: true,
  promptHistory: true,
  reorder: true,
  sidebarBootstrap: true,
  sources: {
    experimental_folders: {
      add: true,
      list: true,
      update: true,
      remove: true,
    },
    add: true,
    delete: true,
    update: true,
  },
  update: true,
};

const SKILLS_AREA_SHAPE: LazyAreaShape<SkillsArea> = {
  getContent: true,
  list: true,
  listFiles: true,
  registry: {
    detail: true,
    entries: true,
    get: true,
    install: true,
    repositoryStars: true,
    search: true,
  },
  remove: true,
  update: true,
};

const SYSTEM_AREA_SHAPE: LazyAreaShape<SystemArea> = {
  uiPreferences: {
    list: true,
    set: true,
    reset: true,
  },
  setMachineEnvironmentVariable: true,
  deleteMachineEnvironmentVariable: true,
  machineEnvironment: true,
  replaceMachineEnvironment: true,
  attention: true,
  aiServices: true,
  setAiServiceSelection: true,
  testAiService: true,
  config: true,
  executionOptions: true,
  cliSkillsStatus: true,
  installCliSkills: true,
  experimental_recordTelemetryEvent: true,
  reloadConfig: true,
  transcribeVoice: true,
  mobileAppReleases: true,
  mobileAppDownloads: true,
  updateExperiments: true,
  quitStatus: true,
  updateGeneralSettings: true,
  updateKeyboardSettings: true,
  providerStates: true,
  usageLimits: true,
  version: true,
  appUpdate: true,
  applyAppUpdate: true,
  acknowledgeAppUpdate: true,
  experimental_scheduleAppUpdate: true,
  experimental_cancelScheduledAppUpdate: true,
  experimental_setAppUpdateAuto: true,
  experimental_cliCommand: true,
  experimental_installCliCommand: true,
  experimental_removeCliCommand: true,
};

const THREAD_SECTIONS_AREA_SHAPE: LazyAreaShape<ThreadSectionsArea> = {
  create: true,
  delete: true,
  list: true,
  update: true,
};

const THREADS_AREA_SHAPE: LazyAreaShape<ThreadsArea> = {
  archive: true,
  archiveAll: true,
  childSummary: true,
  conversationOutline: true,
  count: true,
  listRunning: true,
  defaultExecutionOptions: true,
  delete: true,
  editMessage: true,
  events: {
    list: true,
    wait: true,
  },
  fork: true,
  get: true,
  experimental_listAncestors: true,
  experimental_listDescendants: true,
  experimental_listCascade: true,
  experimental_regenerateTitle: true,
  experimental_export: true,
  experimental_import: true,
  experimental_listPluginMetadata: true,
  getPluginMetadata: true,
  updatePluginMetadata: true,
  queue: {
    list: true,
  },
  interactions: {
    cancel: true,
    get: true,
    list: true,
    resolve: true,
    respond: true,
  },
  sidebarPage: true,
  list: true,
  markRead: true,
  markUnread: true,
  message: true,
  output: true,
  open: true,
  paneAction: true,
  pin: true,
  promptHistory: true,
  queuedMessages: {
    create: true,
    delete: true,
    experimental_holdForEdit: true,
    experimental_releaseEditHold: true,
    list: true,
    reorder: true,
    send: true,
    setGroupBoundary: true,
    update: true,
  },
  reorderPinned: true,
  resolveMentions: true,
  search: true,
  send: true,
  restoreEnvironment: true,
  retry: true,
  spawn: true,
  stop: true,
  compact: true,
  clearContext: true,
  cancelPlan: true,
  clearGoal: true,
  tabs: {
    get: true,
    update: true,
  },
  experimental_backgroundTasks: {
    list: true,
    stop: true,
  },
  experimental_environments: {
    list: true,
    attach: true,
    detach: true,
  },
  context: true,
  experimental_headState: true,
  timeline: true,
  timelineTurnSummaryDetails: true,
  storageFiles: true,
  storageLocation: true,
  storagePaths: true,
  unarchive: true,
  unpin: true,
  update: true,
  wait: true,
};

function createLazyObject<T extends object>(
  load: () => Promise<T>,
  shape: LazyAreaShape<T>,
  eager?: LazyAreaOverrides<T>,
  extraKeys?: readonly string[],
): T {
  const base: Record<string, unknown> = {};
  const createLazyMethod =
    (key: string) =>
    (...args: unknown[]) =>
      load().then((resolved) => {
        const member = (resolved as Record<string, unknown>)[key];
        if (typeof member !== "function") {
          throw new TypeError(`SDK method ${key} is not a function`);
        }
        return Reflect.apply(member, resolved, args);
      });
  for (const [key, spec] of Object.entries(shape)) {
    const eagerValue = eager
      ? (eager as Record<string, unknown>)[key]
      : undefined;
    if (spec === true) {
      base[key] =
        typeof eagerValue === "function" ? eagerValue : createLazyMethod(key);
    } else {
      const loadNested = () =>
        load().then((resolved) => (resolved as Record<string, object>)[key]!);
      base[key] = createLazyObject(
        loadNested,
        spec as LazyAreaShape<object>,
        typeof eagerValue === "object" && eagerValue !== null
          ? (eagerValue as LazyAreaOverrides<object>)
          : undefined,
      );
    }
  }
  if (extraKeys !== undefined) {
    for (const key of extraKeys) {
      if (!(key in base)) {
        base[key] = createLazyMethod(key);
      }
    }
  }
  const dynamicMethods = new Map<
    PropertyKey,
    (...args: unknown[]) => unknown
  >();
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (
        Reflect.has(target, prop) ||
        typeof prop === "symbol" ||
        prop === "then"
      ) {
        return Reflect.get(target, prop, receiver);
      }
      let fn = dynamicMethods.get(prop);
      if (fn === undefined) {
        fn = (...args: unknown[]) =>
          load().then((resolved) => {
            const member = (resolved as Record<PropertyKey, unknown>)[prop];
            if (typeof member !== "function") {
              throw new TypeError(
                `SDK method ${String(prop)} is not a function`,
              );
            }
            return Reflect.apply(member, resolved, args);
          });
        dynamicMethods.set(prop, fn);
      }
      return fn;
    },
  }) as T;
}

function createMemoizedLazyArea<T extends object>(
  loader: () => Promise<T>,
  shape: LazyAreaShape<T>,
  eager?: LazyAreaOverrides<T>,
  extraKeys?: readonly string[],
): T {
  let pending: Promise<T> | null = null;
  const load = (): Promise<T> => {
    if (pending === null) {
      pending = loader().catch((error: unknown) => {
        pending = null;
        throw error;
      });
    }
    return pending;
  };
  return createLazyObject(load, shape, eager, extraKeys);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonEmptyId(value: string, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

export function createBrowserBbSdkAreas(args: CreateBbSdkArgs): BbSdkAreas {
  const { transport } = args;
  const sdkContext = { transport };
  const realtime = createBbRealtimeClient({ transport });
  const baseUrl = transport.baseUrl.replace(/\/$/u, "");

  async function requestPluginJson(
    path: string,
    init?: RequestInit,
  ): Promise<unknown> {
    const url = baseUrl ? `${baseUrl}${path}` : path;
    const response = await transport.resolve(transport.fetch(url, init));
    return response.json();
  }

  return {
    experimental_access: createMemoizedLazyArea(
      () =>
        import("./areas/access.js").then((mod) =>
          mod.createAccessArea(sdkContext),
        ),
      ACCESS_AREA_SHAPE,
      {
        async session(input) {
          return transport.readJson(
            transport.api.v1.access.session.$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async listCredentials(input) {
          return transport.readJson(
            transport.api.v1.access.credentials.$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
      },
    ),
    experimental_desktopBrowsers: createDesktopBrowsersArea(sdkContext),
    experimental_promptHistory: createPromptHistoryArea(sdkContext),
    experimental_server: createServerArea(sdkContext),
    environments: createMemoizedLazyArea(
      () =>
        import("./areas/environments.js").then((mod) =>
          mod.createEnvironmentsArea(sdkContext),
        ),
      ENVIRONMENTS_AREA_SHAPE,
      {
        async list(input) {
          return transport.readJson(
            transport.api.v1.environments.$get(
              {
                query: {
                  ...(input?.projectId === undefined
                    ? {}
                    : { projectId: input.projectId }),
                  ...(input?.hostId === undefined
                    ? {}
                    : { hostId: input.hostId }),
                  ...(input?.environmentProviderId === undefined
                    ? {}
                    : { environmentProviderId: input.environmentProviderId }),
                  ...(input?.heldBy === undefined
                    ? {}
                    : { heldBy: input.heldBy }),
                  ...(input?.instanceKey === undefined
                    ? {}
                    : { instanceKey: input.instanceKey }),
                  ...(input?.status === undefined
                    ? {}
                    : { status: input.status }),
                  ...(input?.path === undefined ? {} : { path: input.path }),
                  ...(input?.limit === undefined
                    ? {}
                    : { limit: String(input.limit) }),
                  ...(input?.offset === undefined
                    ? {}
                    : { offset: String(input.offset) }),
                },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async listProviders(input) {
          const response = await transport.readJson(
            transport.api.v1.system["environment-providers"].$get(
              {
                query: {
                  ...(input?.projectId === undefined
                    ? {}
                    : { projectId: input.projectId }),
                  ...(input?.hostId === undefined
                    ? {}
                    : { hostId: input.hostId }),
                },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
          return response.providers;
        },
        async get(input) {
          const body = await transport.readJson(
            transport.api.v1.environments[":id"].$get(
              { param: { id: input.environmentId } },
              ...signalRequestArgs(input.signal),
            ),
          );
          return body as Awaited<ReturnType<EnvironmentsArea["get"]>>;
        },
        async paths(input) {
          return transport.readJson(
            transport.api.v1.environments[":id"].paths.$get(
              {
                param: { id: input.environmentId },
                query: {
                  includeDirectories: booleanQueryValue(
                    input.includeDirectories,
                  ),
                  includeFiles: booleanQueryValue(input.includeFiles),
                  limit: decimalQueryValue(input.limit),
                  query: input.query,
                  ...(input.folders === undefined
                    ? {}
                    : { folders: input.folders }),
                },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async experimental_repos(input) {
          return transport.readJson(
            transport.api.v1.environments[":id"].repos.$get(
              { param: { id: input.environmentId } },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
      },
      RETIRED_ENVIRONMENT_KEYS,
    ),
    files: createFilesArea(sdkContext),
    hosts: createMemoizedLazyArea(
      () =>
        import("./areas/hosts.js").then((mod) =>
          mod.createHostsArea(sdkContext),
        ),
      HOSTS_AREA_SHAPE,
      {
        experimental_providerCliInstallJobs: {
          async list(input) {
            const response = await transport.readJson(
              transport.api.v1.hosts[":id"]["provider-clis"][
                "install-jobs"
              ].$get(
                { param: { id: input.hostId } },
                ...signalRequestArgs(input.signal),
              ),
            );
            return response.jobs;
          },
          async get(input) {
            const response = await transport.readJson(
              transport.api.v1.hosts[":id"]["provider-clis"]["install-jobs"][
                ":jobId"
              ].$get(
                { param: { id: input.hostId, jobId: input.jobId } },
                ...signalRequestArgs(input.signal),
              ),
            );
            return response.job;
          },
        },
        async list(input) {
          return transport.readJson(
            transport.api.v1.hosts.$get(
              {
                query: {
                  ...(input?.includeCreating === undefined
                    ? {}
                    : {
                        includeCreating: input.includeCreating
                          ? "true"
                          : "false",
                      }),
                  ...(input?.ownerThreadId === undefined
                    ? {}
                    : { ownerThreadId: input.ownerThreadId }),
                  ...(input?.type === undefined ? {} : { type: input.type }),
                },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async get(input) {
          return transport.readJson(
            transport.api.v1.hosts[":id"].$get(
              input.includeRemoved === true
                ? {
                    param: { id: input.hostId },
                    query: { includeRemoved: "true" },
                  }
                : { param: { id: input.hostId } },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async providerCliStatus(input) {
          return transport.readJson(
            transport.api.v1.hosts[":id"]["provider-clis"].status.$get(
              {
                param: { id: input.hostId },
                query: input.refresh ? { refresh: "true" } : {},
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async experimental_listProviders(input) {
          const response = await transport.readJson(
            transport.api.v1.system["machine-providers"].$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
          return response.providers;
        },
        async cloneDefaultPath(input) {
          return transport.readJson(
            transport.api.v1.hosts[":id"]["clone-default-path"].$get(
              {
                param: { id: input.hostId },
                query: { projectId: input.projectId },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async directory(input) {
          return transport.readJson(
            transport.api.v1.hosts[":id"].directory.$get(
              {
                param: { id: input.hostId },
                query: { path: input.path },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async experimental_discoverRepos(input) {
          return transport.readJson(
            transport.api.v1.hosts[":id"]["discovered-repos"].$get(
              { param: { id: input.hostId } },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async pathsExist(input) {
          return transport.readJson(
            transport.api.v1.hosts[":id"].paths.exist.$post(
              {
                param: { id: input.hostId },
                json: { paths: input.paths },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
      },
    ),
    subscribe(subscribeArgs) {
      return realtime.subscribe(subscribeArgs);
    },
    projects: createMemoizedLazyArea(
      () =>
        import("./areas/projects.js").then((mod) =>
          mod.createProjectsArea(sdkContext),
        ),
      PROJECTS_AREA_SHAPE,
      {
        sources: {
          experimental_folders: {
            async list(input) {
              return transport.readJson(
                transport.api.v1.projects[":id"].sources[
                  ":sourceId"
                ].folders.$get(
                  { param: { id: input.projectId, sourceId: input.sourceId } },
                  ...signalRequestArgs(input.signal),
                ),
              );
            },
          },
        },
        async list(input = {}) {
          const { signal, ...query } = input;
          return transport.readJson(
            transport.api.v1.projects.$get(
              {
                query: {
                  ...(query.include === undefined
                    ? {}
                    : { include: query.include }),
                  ...(query.includePersonal === undefined
                    ? {}
                    : {
                        includePersonal: query.includePersonal
                          ? "true"
                          : "false",
                      }),
                },
              },
              ...signalRequestArgs(signal),
            ),
          );
        },
        async get(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"].$get(
              { param: { id: input.projectId } },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async defaultExecutionOptions(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"]["default-execution-options"].$get(
              { param: { id: input.projectId }, query: {} },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async newThreadExecution(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"]["new-thread-execution"].$get(
              {
                param: { id: input.projectId },
                query: {
                  environmentId: input.environmentId,
                  hostId: input.hostId,
                  model: input.model,
                  parentThreadId: input.parentThreadId,
                  providerId: input.providerId,
                },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async branches(input) {
          const { limit, projectId, signal, ...query } = input;
          return transport.readJson(
            transport.api.v1.projects[":id"].branches.$get(
              {
                param: { id: projectId },
                query: { ...query, limit: decimalQueryValue(limit) },
              },
              ...signalRequestArgs(signal),
            ),
          );
        },
        async commands(input) {
          const { projectId, signal, ...query } = input;
          return transport.readJson(
            transport.api.v1.projects[":id"].commands.$get(
              { param: { id: projectId }, query },
              ...signalRequestArgs(signal),
            ),
          );
        },
        async paths(input) {
          const {
            includeDirectories,
            includeFiles,
            limit,
            projectId,
            signal,
            ...query
          } = input;
          return transport.readJson(
            transport.api.v1.projects[":id"].paths.$get(
              {
                param: { id: projectId },
                query: {
                  ...query,
                  includeDirectories: booleanQueryValue(includeDirectories),
                  includeFiles: booleanQueryValue(includeFiles),
                  limit: decimalQueryValue(limit),
                },
              },
              ...signalRequestArgs(signal),
            ),
          );
        },
        async promptHistory(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"]["prompt-history"].$get(
              {
                param: { id: input.projectId },
                query: { limit: decimalQueryValue(input.limit) },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async machineEnvironment(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"]["machine-environment"].$get({
              param: { id: input.projectId },
            }),
          );
        },
        async sidebarBootstrap(input = {}) {
          const extra = input as Record<string, unknown>;
          const query: Record<string, string> = {};
          const hasCompactFields =
            input.view !== undefined ||
            input.attention !== undefined ||
            input.limit !== undefined;
          if (hasCompactFields) {
            query.view = "compact";
            if (input.limit !== undefined) query.limit = String(input.limit);
            if (input.attention !== undefined)
              query.attention = input.attention;
          }
          if (typeof extra.children === "string") {
            query.children = extra.children;
          }
          if (Array.isArray(extra.expanded) && extra.expanded.length > 0) {
            query.expanded = extra.expanded.join(",");
          }
          if (
            Array.isArray(extra.includeThreadIds) &&
            extra.includeThreadIds.length > 0
          ) {
            query.includeThreadIds = extra.includeThreadIds.join(",");
          }
          return transport.readJson(
            transport.api.v1["sidebar-bootstrap"].$get(
              Object.keys(query).length === 0 ? {} : { query },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
      },
    ),
    plugins: createMemoizedLazyArea(
      () =>
        import("./areas/plugins.js").then((mod) =>
          mod.createPluginsArea(sdkContext),
        ),
      PLUGINS_AREA_SHAPE,
      {
        installJobs: {
          async list(input = {}) {
            const json = await requestPluginJson(
              "/api/v1/plugins/install-jobs",
              {
                signal: input.signal,
              },
            );
            if (!isPlainRecord(json) || !Array.isArray(json.jobs)) {
              throw new Error("Invalid plugin install jobs response");
            }
            return json.jobs as Awaited<
              ReturnType<PluginsArea["installJobs"]["list"]>
            >;
          },
          async get(input) {
            const id = requireNonEmptyId(input.jobId, "jobId");
            const json = await requestPluginJson(
              `/api/v1/plugins/install-jobs/${encodeURIComponent(id)}`,
            );
            if (!isPlainRecord(json) || !isPlainRecord(json.job)) {
              throw new Error("Invalid plugin install job response");
            }
            return json.job as Awaited<
              ReturnType<PluginsArea["installJobs"]["get"]>
            >;
          },
        },
        experimental_updateJobs: {
          async list(input = {}) {
            const json = await requestPluginJson(
              "/api/v1/plugins/update-jobs",
              {
                signal: input.signal,
              },
            );
            if (!isPlainRecord(json) || !Array.isArray(json.jobs)) {
              throw new Error("Invalid plugin update jobs response");
            }
            return json.jobs as Awaited<
              ReturnType<PluginsArea["experimental_updateJobs"]["list"]>
            >;
          },
          async get(input) {
            const id = requireNonEmptyId(input.jobId, "jobId");
            const json = await requestPluginJson(
              `/api/v1/plugins/update-jobs/${encodeURIComponent(id)}`,
            );
            if (!isPlainRecord(json) || !isPlainRecord(json.job)) {
              throw new Error("Invalid plugin update job response");
            }
            return json.job as Awaited<
              ReturnType<PluginsArea["experimental_updateJobs"]["get"]>
            >;
          },
        },
        marketplaces: {
          async list(input = {}) {
            const json = await requestPluginJson("/api/v1/marketplaces", {
              signal: input.signal,
            });
            if (!isPlainRecord(json) || !Array.isArray(json.marketplaces)) {
              throw new Error("Invalid plugin marketplaces response");
            }
            return json.marketplaces as Awaited<
              ReturnType<PluginsArea["marketplaces"]["list"]>
            >;
          },
        },
        async list(input = {}) {
          const json = await requestPluginJson("/api/v1/plugins", {
            signal: input.signal,
          });
          if (!isPlainRecord(json) || !Array.isArray(json.plugins)) {
            throw new Error("Invalid plugin list response");
          }
          for (const row of json.plugins) {
            if (
              !isPlainRecord(row) ||
              typeof row.id !== "string" ||
              typeof row.version !== "string" ||
              typeof row.provenance !== "string" ||
              typeof row.sourceDisplay !== "string" ||
              typeof row.isOrphanedBuiltin !== "boolean" ||
              !isPlainRecord(row.updateState)
            ) {
              throw new Error("Invalid installed plugin row");
            }
            const lastFailure = row.updateState.lastFailure;
            if (
              lastFailure !== undefined &&
              (!isPlainRecord(lastFailure) ||
                typeof lastFailure.version !== "string" ||
                typeof lastFailure.label !== "string" ||
                typeof lastFailure.at !== "number" ||
                !Number.isFinite(lastFailure.at) ||
                typeof lastFailure.detail !== "string")
            ) {
              throw new Error("Invalid plugin updateState.lastFailure");
            }
          }
          return json as Awaited<ReturnType<PluginsArea["list"]>>;
        },
        async experimental_getSafeMode(input = {}) {
          const json = await requestPluginJson("/api/v1/plugins/safe-mode", {
            signal: input.signal,
          });
          if (!isPlainRecord(json) || typeof json.enabled !== "boolean") {
            throw new Error("Invalid plugin safe-mode response");
          }
          return json as Awaited<
            ReturnType<PluginsArea["experimental_getSafeMode"]>
          >;
        },
        async listUpdateResults(input = {}) {
          const json = await requestPluginJson("/api/v1/plugins/updates", {
            signal: input.signal,
          });
          if (!isPlainRecord(json) || !Array.isArray(json.results)) {
            throw new Error("Invalid plugin updates response");
          }
          return json.results as Awaited<
            ReturnType<PluginsArea["listUpdateResults"]>
          >;
        },
        async getSettings(input) {
          const id = requireNonEmptyId(input.pluginId, "pluginId");
          const json = await requestPluginJson(
            `/api/v1/plugins/${encodeURIComponent(id)}/settings`,
            { signal: input.signal },
          );
          if (!isPlainRecord(json)) {
            throw new Error("Invalid plugin settings response");
          }
          return json as Awaited<ReturnType<PluginsArea["getSettings"]>>;
        },
        async getSource(input) {
          const id = requireNonEmptyId(input.pluginId, "pluginId");
          const json = await requestPluginJson(
            `/api/v1/plugins/${encodeURIComponent(id)}/source`,
            { signal: input.signal },
          );
          if (!isPlainRecord(json)) {
            throw new Error("Invalid plugin source response");
          }
          return json as Awaited<ReturnType<PluginsArea["getSource"]>>;
        },
        async enable(input) {
          const id = requireNonEmptyId(input.pluginId, "pluginId");
          const json = await requestPluginJson(
            `/api/v1/plugins/${encodeURIComponent(id)}/enable`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
            },
          );
          if (!isPlainRecord(json) || !isPlainRecord(json.plugin)) {
            throw new Error("Invalid plugin enable response");
          }
          return json.plugin as Awaited<ReturnType<PluginsArea["enable"]>>;
        },
        async disable(input) {
          const id = requireNonEmptyId(input.pluginId, "pluginId");
          const json = await requestPluginJson(
            `/api/v1/plugins/${encodeURIComponent(id)}/disable`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
            },
          );
          if (!isPlainRecord(json) || !isPlainRecord(json.plugin)) {
            throw new Error("Invalid plugin disable response");
          }
          return json.plugin as Awaited<ReturnType<PluginsArea["disable"]>>;
        },
        async remove(input) {
          const id = requireNonEmptyId(input.pluginId, "pluginId");
          const json = await requestPluginJson(
            `/api/v1/plugins/${encodeURIComponent(id)}`,
            { method: "DELETE" },
          );
          if (!isPlainRecord(json)) {
            throw new Error("Invalid plugin remove response");
          }
          return json as Awaited<ReturnType<PluginsArea["remove"]>>;
        },
        async reload(input = {}) {
          const query = input.pluginId
            ? `?id=${encodeURIComponent(requireNonEmptyId(input.pluginId, "pluginId"))}`
            : "";
          const json = await requestPluginJson(
            `/api/v1/plugins/reload${query}`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
            },
          );
          if (!isPlainRecord(json)) {
            throw new Error("Invalid plugin reload response");
          }
          return json as Awaited<ReturnType<PluginsArea["reload"]>>;
        },
        async experimental_discoverRpc(input = {}) {
          const params = new URLSearchParams();
          if (input.pluginId !== undefined) {
            params.set(
              "pluginId",
              requireNonEmptyId(input.pluginId, "pluginId"),
            );
          }
          if (input.method !== undefined) {
            params.set("method", requireNonEmptyId(input.method, "method"));
          }
          const json = await requestPluginJson(
            `/api/v1/plugins/rpc?${params}`,
            {
              signal: input.signal,
            },
          );
          if (!Array.isArray(json)) {
            throw new Error("Invalid plugin RPC discovery response");
          }
          return json as Awaited<
            ReturnType<PluginsArea["experimental_discoverRpc"]>
          >;
        },
        async callRpc(input) {
          const id = requireNonEmptyId(input.pluginId, "pluginId");
          const method = requireNonEmptyId(input.method, "method");
          const json = await requestPluginJson(
            `/api/v1/plugins/${encodeURIComponent(id)}/rpc/${encodeURIComponent(method)}`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input.input ?? null),
              signal: input.signal,
            },
          );
          if (!isPlainRecord(json) || json.ok !== true) {
            throw new Error("Invalid plugin RPC response");
          }
          return input.outputSchema.parse(json.result);
        },
      },
    ),
    providers: createProvidersArea(sdkContext),
    skills: createMemoizedLazyArea(
      () =>
        import("./areas/skills.js").then((mod) =>
          mod.createSkillsArea(sdkContext),
        ),
      SKILLS_AREA_SHAPE,
      {
        async getContent(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"].skills.content.$get(
              {
                param: { id: input.projectId },
                query: {
                  skillId: input.skillId,
                  path: input.path,
                  environmentId: input.environmentId ?? "",
                },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async list(input) {
          const response: {
            skills: Array<
              Omit<SkillSummary, "providers"> & {
                providers?: SkillSummary["providers"];
                provider?: SkillSummary["providers"][number] | null;
              }
            >;
          } = await transport.readJson(
            transport.api.v1.projects[":id"].skills.$get(
              {
                param: { id: input.projectId },
                query: { environmentId: input.environmentId ?? "" },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
          return {
            skills: response.skills.map((skill) => ({
              ...skill,
              providers:
                skill.providers ??
                (skill.provider === null || skill.provider === undefined
                  ? []
                  : [skill.provider]),
            })),
          };
        },
        async listFiles(input) {
          return transport.readJson(
            transport.api.v1.projects[":id"].skills.files.$get(
              {
                param: { id: input.projectId },
                query: {
                  skillId: input.skillId,
                  environmentId: input.environmentId ?? "",
                },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
      },
    ),
    status: createStatusArea(sdkContext),
    system: createMemoizedLazyArea(
      () =>
        import("./areas/system.js").then((mod) =>
          mod.createSystemArea(sdkContext),
        ),
      SYSTEM_AREA_SHAPE,
      {
        uiPreferences: {
          async list(input) {
            return transport.readJson(
              transport.api.v1.preferences.ui.$get(
                {},
                ...signalRequestArgs(input?.signal),
              ),
            );
          },
          async set(input) {
            const body = await transport.readJson(
              transport.api.v1.preferences.ui[":key"].$put({
                json: {
                  expectedRevision: input.expectedRevision,
                  value: input.value,
                },
                param: { key: input.key },
              }),
            );
            return body as UiPreferenceResponse<typeof input.key>;
          },
          async reset(input) {
            const body = await transport.readJson(
              transport.api.v1.preferences.ui[":key"].$delete({
                param: { key: input.key },
              }),
            );
            return body as UiPreferenceResponse<typeof input.key>;
          },
        },
        async attention(input) {
          return transport.readJson(
            transport.api.v1.system.attention.$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async aiServices(input) {
          return transport.readJson(
            transport.api.v1.system["ai-services"].$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async config(input) {
          return transport.readJson(
            transport.api.v1.system.config.$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async executionOptions(input = {}) {
          return readExecutionOptions(transport, input);
        },
        async cliSkillsStatus(input = {}) {
          return transport.readJson(
            transport.api.v1.system["cli-skills"].$get(
              {
                query:
                  input.hostIds === undefined
                    ? {}
                    : { hostIds: input.hostIds.join(",") },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async machineEnvironment() {
          return transport.readJson(
            transport.api.v1.settings["machine-environment"].$get(),
          );
        },
        async experimental_recordTelemetryEvent(input, options) {
          return transport.readJson(
            transport.api.v1.system.telemetry.events.$post(
              { json: input },
              ...(options === undefined
                ? []
                : [{ init: { keepalive: options.keepalive } }]),
            ),
          );
        },
        async mobileAppReleases() {
          return transport.readJson(
            transport.api.v1.system["mobile-app-releases"].$get(),
          );
        },
        mobileAppDownloads() {
          return { ...mobileAppDownloads };
        },
        async quitStatus() {
          return transport.readJson(
            transport.api.v1.system["quit-status"].$get(),
          );
        },
        async providerStates(input = {}) {
          return transport.readJson(
            transport.api.v1.system.providers.state.$get(
              {
                query: {
                  environmentId: input.environmentId,
                  hostId: input.hostId,
                  providerId: input.providerId,
                },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async usageLimits(input = {}) {
          return transport.readJson(
            transport.api.v1.system["usage-limits"].$get(
              {
                query: {
                  hostId: input.hostId,
                  providerId: input.providerId,
                  refresh:
                    input.refresh === undefined
                      ? undefined
                      : input.refresh
                        ? "true"
                        : "false",
                },
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async version(input) {
          return transport.readJson(
            transport.api.v1.system.version.$get(
              {
                query:
                  input?.force === undefined
                    ? {}
                    : { force: input.force ? "true" : "false" },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async appUpdate(input) {
          return transport.readJson(
            transport.api.v1.system["app-update"].$get(
              {
                query:
                  input?.force === undefined
                    ? {}
                    : { force: input.force ? "true" : "false" },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async experimental_cliCommand(input) {
          return transport.readJson(
            transport.api.v1.system["cli-command"].$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
      },
    ),
    terminals: createTerminalsArea(sdkContext),
    theme: createThemeArea(sdkContext),
    threadSections: createMemoizedLazyArea(
      () =>
        import("./areas/thread-sections.js").then((mod) =>
          mod.createThreadSectionsArea(sdkContext),
        ),
      THREAD_SECTIONS_AREA_SHAPE,
      {
        async list(input) {
          const body = await transport.readJson(
            transport.api.v1["thread-sections"].$get(
              {},
              ...signalRequestArgs(input?.signal),
            ),
          );
          if (!Array.isArray(body)) {
            throw new Error("Invalid thread sections response");
          }
          return body;
        },
      },
    ),
    threads: createMemoizedLazyArea(
      () =>
        import("./areas/threads.js").then((mod) =>
          mod.createThreadsArea(sdkContext),
        ),
      THREADS_AREA_SHAPE,
      {
        interactions: {
          async list(input) {
            return transport.readJson(
              transport.api.v1.threads[":id"].interactions.$get(
                { param: { id: input.threadId } },
                ...signalRequestArgs(input.signal),
              ),
            );
          },
        },
        queuedMessages: {
          async list(input) {
            return transport.readJson(
              transport.api.v1.threads[":id"]["queued-messages"].$get(
                { param: { id: input.threadId } },
                ...signalRequestArgs(input.signal),
              ),
            );
          },
        },
        tabs: {
          async get(input) {
            const body = await transport.readJson(
              transport.api.v1.threads[":id"].tabs.$get(
                { param: { id: input.threadId } },
                ...signalRequestArgs(input.signal),
              ),
            );
            return body as Awaited<ReturnType<ThreadsArea["tabs"]["get"]>>;
          },
        },
        async childSummary(input) {
          return transport.readJson(
            transport.api.v1.threads[":id"]["child-summary"].$get(
              { param: { id: input.threadId } },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async count(input) {
          return transport.readJson(
            transport.api.v1.threads.count.$get(
              {
                query: {
                  ...(input?.status === undefined
                    ? {}
                    : { status: input.status }),
                  ...(input?.hostId === undefined
                    ? {}
                    : { hostId: input.hostId }),
                  ...(input?.providerId === undefined
                    ? {}
                    : { providerId: input.providerId }),
                  ...(input?.projectId === undefined
                    ? {}
                    : { projectId: input.projectId }),
                  ...(input?.parentThreadId === undefined
                    ? {}
                    : { parentThreadId: input.parentThreadId }),
                  ...(input?.groupBy === undefined
                    ? {}
                    : { groupBy: input.groupBy }),
                  ...(input?.includeArchived === undefined
                    ? {}
                    : {
                        includeArchived: booleanQueryValue(
                          input.includeArchived,
                        ),
                      }),
                  ...(input?.includeHidden === undefined
                    ? {}
                    : {
                        includeHidden: booleanQueryValue(input.includeHidden),
                      }),
                },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async listRunning(input) {
          return transport.readJson(
            transport.api.v1.threads.running.$get(
              input?.experimental_includeDispatchOccupancy === undefined
                ? {}
                : {
                    query: {
                      experimental_includeDispatchOccupancy:
                        input.experimental_includeDispatchOccupancy
                          ? "true"
                          : "false",
                    },
                  },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
        async defaultExecutionOptions(input) {
          return transport.readJson(
            transport.api.v1.threads[":id"]["default-execution-options"].$get(
              { param: { id: input.threadId } },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async get(input) {
          return transport.readJson(
            transport.api.v1.threads[":id"].$get(
              {
                param: { id: input.threadId },
                ...(input.include === undefined &&
                input.experimental_includeDeleted === undefined
                  ? {}
                  : {
                      query: {
                        ...(input.include === undefined
                          ? {}
                          : { include: input.include }),
                        ...(input.experimental_includeDeleted === undefined
                          ? {}
                          : {
                              experimental_includeDeleted:
                                input.experimental_includeDeleted
                                  ? "true"
                                  : "false",
                            }),
                      },
                    }),
              },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async sidebarPage(input = {}) {
          const extra = input as Record<string, unknown>;
          const query: Record<string, string> = {
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.sectionId === undefined
              ? {}
              : { sectionId: input.sectionId }),
            ...(input.unsectioned ? { unsectioned: "true" } : {}),
            ...(input.limit === undefined
              ? {}
              : { limit: String(input.limit) }),
            ...(typeof extra.children === "string"
              ? { children: extra.children }
              : {}),
            ...(Array.isArray(extra.expanded) && extra.expanded.length > 0
              ? { expanded: extra.expanded.join(",") }
              : {}),
            ...(Array.isArray(extra.includeThreadIds) &&
            extra.includeThreadIds.length > 0
              ? { includeThreadIds: extra.includeThreadIds.join(",") }
              : {}),
          };
          return transport.readJson(
            transport.api.v1.threads["sidebar-page"].$get(
              { query },
              ...signalRequestArgs(input.signal),
            ),
          );
        },
        async list(input) {
          return transport.readJson(
            transport.api.v1.threads.$get(
              {
                query: {
                  ...(input?.projectId ? { projectId: input.projectId } : {}),
                  ...(input?.environmentId
                    ? { environmentId: input.environmentId }
                    : {}),
                  ...(input?.hostId ? { hostId: input.hostId } : {}),
                  ...(input?.parentThreadId
                    ? { parentThreadId: input.parentThreadId }
                    : {}),
                  ...(input?.sourceThreadId
                    ? { sourceThreadId: input.sourceThreadId }
                    : {}),
                  ...(input?.sectionId ? { sectionId: input.sectionId } : {}),
                  ...(input?.originKind
                    ? { originKind: input.originKind }
                    : {}),
                  ...(input?.originPluginId
                    ? { originPluginId: input.originPluginId }
                    : {}),
                  ...(input?.threadIds === undefined
                    ? {}
                    : { threadIds: input.threadIds.join(",") }),
                  ...(input?.archived === undefined
                    ? {}
                    : { archived: input.archived ? "true" : "false" }),
                  ...(input?.unsectioned === undefined
                    ? {}
                    : { unsectioned: input.unsectioned ? "true" : "false" }),
                  ...(input?.includeHidden === undefined
                    ? {}
                    : {
                        includeHidden: input.includeHidden ? "true" : "false",
                      }),
                  ...(input?.limit === undefined
                    ? {}
                    : { limit: String(input.limit) }),
                  ...(input?.offset === undefined
                    ? {}
                    : { offset: String(input.offset) }),
                  ...(input?.hasParent === undefined
                    ? {}
                    : { hasParent: input.hasParent ? "true" : "false" }),
                },
              },
              ...signalRequestArgs(input?.signal),
            ),
          );
        },
      },
    ),
  };
}

const BUILTIN_PLAN_COMMAND_TEXT = "/plan";

export function createBuiltinPlanCommandTextInput(
  text: string,
): Extract<PromptInput, { type: "text" }> {
  return {
    type: "text",
    text:
      text.length > 0
        ? `${BUILTIN_PLAN_COMMAND_TEXT} ${text}`
        : BUILTIN_PLAN_COMMAND_TEXT,
    mentions: [
      {
        start: 0,
        end: BUILTIN_PLAN_COMMAND_TEXT.length,
        resource: {
          kind: "command",
          trigger: "/",
          name: "plan",
          source: "command",
          origin: "builtin",
          label: "plan",
          argumentHint: null,
        },
      },
    ],
  };
}

export function createBbSdk(args: CreateBbSdkWithGuideArgs): BbSdk;
export function createBbSdk(args: CreateBbSdkArgs): BbSdkAreas;
export function createBbSdk(
  args: CreateBbSdkArgs | CreateBbSdkWithGuideArgs,
): BbSdkAreas | BbSdk {
  const areas = createBrowserBbSdkAreas(args);
  return "guide" in args ? { ...areas, guide: args.guide } : areas;
}
