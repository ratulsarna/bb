import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const SESSION_CACHE_VERSION_FILE_NAME = "session-cache-version.json";

export interface DesktopSessionHttpCache {
  clearCache(): Promise<void>;
}

export interface DesktopSessionCacheFs {
  mkdir(
    path: string,
    options: { recursive: true },
  ): Promise<string | undefined>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string, encoding: "utf8"): Promise<void>;
}

export interface ClearPackagedSessionCacheArgs {
  currentVersion: string;
  fs?: DesktopSessionCacheFs;
  isPackaged: boolean;
  onError?(error: unknown): void;
  session: DesktopSessionHttpCache;
  userDataPath: string;
}

const defaultFs: DesktopSessionCacheFs = {
  mkdir,
  readFile,
  writeFile,
};

function parseMarkerVersion(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      typeof parsed.version === "string"
    ) {
      const trimmed = parsed.version.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function clearPackagedSessionCacheOnVersionChange(
  args: ClearPackagedSessionCacheArgs,
): Promise<boolean> {
  if (!args.isPackaged) {
    return false;
  }

  const fsImpl = args.fs ?? defaultFs;
  const markerPath = join(args.userDataPath, SESSION_CACHE_VERSION_FILE_NAME);
  const currentVersion = args.currentVersion.trim();

  let previousVersion: string | null = null;
  try {
    previousVersion = parseMarkerVersion(
      await fsImpl.readFile(markerPath, "utf8"),
    );
  } catch {
    previousVersion = null;
  }

  if (currentVersion.length > 0 && previousVersion === currentVersion) {
    return false;
  }

  await args.session.clearCache();

  if (currentVersion.length > 0) {
    try {
      await fsImpl.mkdir(args.userDataPath, { recursive: true });
      await fsImpl.writeFile(
        markerPath,
        `${JSON.stringify({ version: currentVersion })}\n`,
        "utf8",
      );
    } catch (error) {
      args.onError?.(error);
    }
  }

  return true;
}
