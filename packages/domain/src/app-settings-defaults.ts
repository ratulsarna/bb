import type { AppSettings } from "./app-settings.js";

export const MANAGED_BRANCH_PREFIX_MAX_LENGTH = 64;

export const DEFAULT_MANAGED_BRANCH_PREFIX = "bb/";

export const LOCAL_NETWORK_SERVER_ACCESS_PROVIDER_ID = "local-network";
export const MANUAL_SERVER_ACCESS_PROVIDER_ID = "direct";

export const IDLE_PROVIDER_SESSION_TIMEOUT_MINUTES = [
  0, 5, 10, 30, 60,
] as const;

export const defaultAppSettings: AppSettings = {
  showKeyboardHints: true,
  steerActiveThreadOnEnter: true,
  terminalCopyOnSelect: true,
  confirmThreadArchive: true,
  confirmDesktopQuit: true,
  showDiagnosticEvents: false,
  keepHistoryAfterContextClear: false,
  summarizeShellCommands: true,
  resumeThreadsAfterRestart: false,
  providerOrder: [],
  defaultProviderId: null,
  providerCompletedTurnDisplay: {},
  streamerMode: false,
  allowFastServiceTier: true,
  telemetryEnabled: true,
  managedBranchPrefix: DEFAULT_MANAGED_BRANCH_PREFIX,
  idleProviderSessionTimeoutMinutes: 30,
  machineServerUrl: null,
  serverAccessOrder: [],
  localNetworkEnabled: false,
  machineGitCredentialsEnabled: true,
  onboardingCompletedAt: null,
  earlyAdopter: false,
};
