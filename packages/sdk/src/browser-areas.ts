import { mobileAppDownloads } from "@bb/domain/mobile-app";
import type { PromptInput } from "@bb/domain";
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
import { readExecutionOptions, signalRequestArgs } from "./areas/common.js";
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

export function createBrowserBbSdkAreas(args: CreateBbSdkArgs): BbSdkAreas {
  const { transport } = args;
  const sdkContext = { transport };
  const realtime = createBbRealtimeClient({ transport });

  return {
    experimental_access: createMemoizedLazyArea(
      () =>
        import("./areas/access.js").then((mod) =>
          mod.createAccessArea(sdkContext),
        ),
      ACCESS_AREA_SHAPE,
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
      undefined,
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
    ),
    plugins: createMemoizedLazyArea(
      () =>
        import("./areas/plugins.js").then((mod) =>
          mod.createPluginsArea(sdkContext),
        ),
      PLUGINS_AREA_SHAPE,
    ),
    providers: createProvidersArea(sdkContext),
    skills: createMemoizedLazyArea(
      () =>
        import("./areas/skills.js").then((mod) =>
          mod.createSkillsArea(sdkContext),
        ),
      SKILLS_AREA_SHAPE,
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
        mobileAppDownloads() {
          return { ...mobileAppDownloads };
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
    ),
    threads: createMemoizedLazyArea(
      () =>
        import("./areas/threads.js").then((mod) =>
          mod.createThreadsArea(sdkContext),
        ),
      THREADS_AREA_SHAPE,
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
