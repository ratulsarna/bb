import {
  APP_SHELL_BOOT_CONFIG_ELEMENT_ID,
  appShellBootConfigSchema,
  type AppShellBootConfig,
} from "@bb/server-contract";

let bootConfig: AppShellBootConfig | null = null;

function parseShellBootConfig(text: string): AppShellBootConfig | null {
  try {
    const parsed = appShellBootConfigSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function readAppShellBootConfig(
  doc: Document,
): AppShellBootConfig | null {
  const element = doc.getElementById(APP_SHELL_BOOT_CONFIG_ELEMENT_ID);
  if (element === null) {
    bootConfig = null;
    return null;
  }
  element.remove();
  const parsed = parseShellBootConfig(element.textContent ?? "");
  if (parsed === null) {
    console.warn("bb: ignoring an unreadable boot config in the app shell");
    bootConfig = null;
    return null;
  }
  bootConfig = parsed;
  return parsed;
}

export function getAppShellBootConfig(): AppShellBootConfig | null {
  return bootConfig;
}

export function clearAppShellBootConfig(): void {
  bootConfig = null;
}

export function setAppShellBootConfigForTest(
  config: AppShellBootConfig | null,
): void {
  bootConfig = config;
}
