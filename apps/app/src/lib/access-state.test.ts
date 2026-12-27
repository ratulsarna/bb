// @vitest-environment jsdom

import {
  APP_SHELL_ACCESS_ELEMENT_ID,
  appShellAccessStateSchema,
} from "@bb/server-contract/access-shell";
import type { AccessSessionResponse } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAccessState,
  onSignedOut,
  parseAppShellAccessState,
  readAccessStateFromAppShell,
  reportAccessError,
  resetAccessStateForTest,
  showPairingScreen,
  watchSessionOnSocketLoss,
} from "./access-state";
import { HttpError } from "./api";

afterEach(() => {
  resetAccessStateForTest();
});

function socketLossSource() {
  const listeners = new Set<() => void>();
  return {
    onSocketLost(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    loseSocket() {
      for (const listener of listeners) listener();
    },
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("watchSessionOnSocketLoss", () => {
  it("checks the session after each lost socket and shows the pairing screen only once the server says this device is signed out", async () => {
    const socket = socketLossSource();
    const signedOut = deferred<AccessSessionResponse>();
    const readSession = vi
      .fn<() => Promise<AccessSessionResponse>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        authenticated: true,
        via: "credential",
        credentialId: "acc_1",
        problem: null,
        requireSignIn: true,
      })
      .mockReturnValueOnce(signedOut.promise);
    watchSessionOnSocketLoss({
      onSocketLost: socket.onSocketLost,
      readSession,
    });

    socket.loseSocket();
    await vi.waitFor(() => expect(readSession).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(getAccessState()).toEqual({ signedIn: true });

    socket.loseSocket();
    await vi.waitFor(() => expect(readSession).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(getAccessState()).toEqual({ signedIn: true });

    await vi.waitFor(() => {
      socket.loseSocket();
      expect(readSession).toHaveBeenCalledTimes(3);
    });
    socket.loseSocket();
    socket.loseSocket();
    expect(readSession).toHaveBeenCalledTimes(3);
    expect(getAccessState()).toEqual({ signedIn: true });

    signedOut.resolve({
      authenticated: false,
      via: null,
      credentialId: null,
      problem: null,
      requireSignIn: true,
    });
    await vi.waitFor(() =>
      expect(getAccessState()).toEqual({
        signedIn: false,
        reason: "unauthenticated",
      }),
    );

    socket.loseSocket();
    expect(readSession).toHaveBeenCalledTimes(3);
  });
});

describe("onSignedOut", () => {
  it("runs once when this device goes from signed in to signed out, whichever path reports it", () => {
    const signedOut = vi.fn();
    const stop = onSignedOut(signedOut);

    reportAccessError(new Error("network down"));
    expect(signedOut).not.toHaveBeenCalled();

    showPairingScreen();
    showPairingScreen();
    expect(signedOut).toHaveBeenCalledTimes(1);

    resetAccessStateForTest();
    reportAccessError(
      new HttpError({
        status: 401,
        code: "unauthenticated",
        message: "Sign in",
      }),
    );
    expect(signedOut).toHaveBeenCalledTimes(2);

    stop();
    resetAccessStateForTest();
    showPairingScreen();
    expect(signedOut).toHaveBeenCalledTimes(2);
  });
});

describe("parseAppShellAccessState parity", () => {
  it("matches appShellAccessStateSchema across valid and invalid shapes", () => {
    const cases: unknown[] = [
      { authenticated: true },
      { authenticated: false },
      { authenticated: true, extra: 1 },
      { authenticated: "true" },
      {},
      null,
      [],
      "true",
    ];
    for (const candidate of cases) {
      const expected = appShellAccessStateSchema.safeParse(candidate);
      const actual = parseAppShellAccessState(candidate);
      if (expected.success) {
        expect(actual).toEqual(expected.data);
      } else {
        expect(actual).toBeNull();
      }
    }
  });

  it("reads signed-in and signed-out states from the app shell script element", () => {
    const signedOutEl = document.createElement("script");
    signedOutEl.id = APP_SHELL_ACCESS_ELEMENT_ID;
    signedOutEl.type = "application/json";
    signedOutEl.textContent = JSON.stringify({ authenticated: false });
    document.body.appendChild(signedOutEl);
    expect(readAccessStateFromAppShell(document)).toBe("signed-out");
    expect(getAccessState()).toEqual({
      signedIn: false,
      reason: "unauthenticated",
    });

    resetAccessStateForTest();
    const signedInEl = document.createElement("script");
    signedInEl.id = APP_SHELL_ACCESS_ELEMENT_ID;
    signedInEl.type = "application/json";
    signedInEl.textContent = JSON.stringify({ authenticated: true });
    document.body.appendChild(signedInEl);
    expect(readAccessStateFromAppShell(document)).toBe("signed-in");
    expect(getAccessState()).toEqual({ signedIn: true });
  });
});
