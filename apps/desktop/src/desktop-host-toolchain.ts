export interface HostToolchainLike {
  environment(): NodeJS.ProcessEnv;
  refresh(): Promise<void>;
}

export interface DesktopHostToolchainController {
  ensureReady(): Promise<void>;
  start(): void;
}

export interface CreateDesktopHostToolchainControllerArgs {
  env?: NodeJS.ProcessEnv;
  isPackaged: boolean;
  onError?(error: unknown): void;
  toolchain: HostToolchainLike;
}

export function createDesktopHostToolchainController(
  args: CreateDesktopHostToolchainControllerArgs,
): DesktopHostToolchainController {
  if (!args.isPackaged) {
    const resolved = Promise.resolve();
    return {
      ensureReady: () => resolved,
      start: () => {},
    };
  }

  const targetEnv = args.env ?? process.env;
  let readyPromise: Promise<void> | null = null;

  function start(): void {
    if (readyPromise !== null) {
      return;
    }
    readyPromise = (async () => {
      try {
        await args.toolchain.refresh();
        Object.assign(targetEnv, args.toolchain.environment());
      } catch (error) {
        args.onError?.(error);
      }
    })();
  }

  return {
    ensureReady() {
      start();
      return readyPromise ?? Promise.resolve();
    },
    start,
  };
}
