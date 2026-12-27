import { APP_SURFACE_HEADER_NAME } from "@bb/config/app-surface";
import {
  buildBridgeInjectionScript,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetNativeShellForTests } from "@/lib/native-shell";
import { appSurfaceRequestInit, getAppSurface } from "./app-surface";

const mobileHandshake: NativeShellHandshake = {
  bridgeVersion: 1,
  appVersion: "0.39.0",
  platform: "ios",
  profileMode: "connect",
  secureContext: true,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  capabilities: ["haptic", "badge", "share", "open-external", "safe-area"],
};

describe("app surface request metadata", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetNativeShellForTests();
  });

  it("marks requests from the bb mobile shell as mobile", () => {
    const fakeWindow: Record<string, unknown> = {
      ReactNativeWebView: { postMessage: () => {} },
    };
    // eslint-disable-next-line no-new-func
    new Function("window", buildBridgeInjectionScript(mobileHandshake))(
      fakeWindow,
    );
    vi.stubGlobal("window", fakeWindow);
    resetNativeShellForTests();

    const init = appSurfaceRequestInit();

    expect(getAppSurface()).toBe("mobile");
    expect(new Headers(init.headers).get(APP_SURFACE_HEADER_NAME)).toBe(
      "mobile",
    );
  });

  it("defaults to no-store and switches to no-cache only for revalidated GET API endpoints", () => {
    expect(appSurfaceRequestInit().cache).toBe("no-store");
    expect(
      appSurfaceRequestInit(undefined, "/api/v1/system/providers").cache,
    ).toBe("no-store");
    expect(
      appSurfaceRequestInit(undefined, "/api/v1/sidebar-bootstrap?limit=50")
        .cache,
    ).toBe("no-cache");
    expect(
      appSurfaceRequestInit(
        undefined,
        "http://localhost:3000/api/v1/plugins/contributions",
      ).cache,
    ).toBe("no-cache");
    expect(
      appSurfaceRequestInit(
        undefined,
        new URL("http://localhost:3000/api/v1/plugins/shell-summary"),
      ).cache,
    ).toBe("no-cache");
    expect(
      appSurfaceRequestInit(
        undefined,
        new Request("http://localhost:3000/api/v1/system/providers/catalog"),
      ).cache,
    ).toBe("no-cache");
    expect(
      appSurfaceRequestInit({ method: "POST" }, "/api/v1/sidebar-bootstrap")
        .cache,
    ).toBe("no-store");
    expect(
      appSurfaceRequestInit({ cache: "no-store" }, "/api/v1/sidebar-bootstrap")
        .cache,
    ).toBe("no-store");
  });
});
