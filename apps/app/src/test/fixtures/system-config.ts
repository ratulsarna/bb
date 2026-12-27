import { defaultAppSettings } from "@bb/domain/app-settings-defaults";
import { defaultAppTheme } from "@bb/domain/app-theme-defaults";
import { defaultExperiments } from "@bb/domain/experiments-defaults";
import { defaultFeatureFlags } from "@bb/domain/feature-flags-defaults";
import type { SystemConfigResponse } from "@bb/server-contract";

export function makeSystemConfig(
  overrides: Partial<SystemConfigResponse> = {},
): SystemConfigResponse {
  return {
    serverId: "server_test",
    routes: [],
    serverAccess: {
      providers: [],
      effectiveUrl: null,
      urlSource: null,
      localNetwork: {
        bindHost: "127.0.0.1",
        addresses: [],
        listenerError: null,
      },
    },
    generalSettings: defaultAppSettings,
    keybindings: [],
    defaultKeybindings: [],
    keybindingOverrides: [],
    experiments: defaultExperiments,
    requireSignIn: false,
    performanceDiagnosticsAvailable: false,
    appearance: defaultAppTheme,
    customThemes: [],
    pluginThemes: [],
    featureFlags: defaultFeatureFlags,
    hostDaemonPort: null,
    localHelperPorts: [],
    serverUrl: "http://localhost:38886",
    primaryHostId: null,
    primaryHostPlatform: null,
    voiceTranscriptionEnabled: false,
    dataDir: "/tmp/bb-test",
    ...overrides,
  };
}
