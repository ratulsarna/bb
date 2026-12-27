// @vitest-environment jsdom

import { systemEnvironmentProviderSchema } from "@bb/server-contract/system-environment-providers";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  environmentProviderListCacheKey,
  parseCachedEnvironmentProviderList,
  readCachedEnvironmentProviderList,
  writeCachedEnvironmentProviderList,
} from "./environment-provider-list-cache";

const zodListSchema = z.array(systemEnvironmentProviderSchema);

const BASE_PROVIDER = {
  machineProviderId: null,
  id: "git-worktree",
  displayName: "Worktree",
  description: "Prepare a workspace.",
  icon: "GitBranch",
  logoUrl: null,
  pluginId: "environment-git-worktree",
  requires: {
    projectCheckout: true,
    gitCheckout: true,
    gitRemote: false,
    projectless: false,
  },
  inputs: { branch: "main", nested: [1, true, null] },
  acceptsEmptyInputs: true,
  availability: { status: "available" },
  machineAvailability: {
    host_1: { status: "setup-required", message: "Install git" },
    host_2: { status: "unavailable", message: "Offline" },
    host_3: null,
  },
};

afterEach(() => {
  window.localStorage.clear();
});

describe("environment-provider-list-cache", () => {
  it("matches z.array(systemEnvironmentProviderSchema) across valid and invalid payloads", () => {
    const cases: unknown[] = [
      [],
      [BASE_PROVIDER],
      [
        {
          ...BASE_PROVIDER,
          environmentProviderId: "env-prov-1",
          machineProviderId: "mach-1",
          logoUrl: "https://example.com/logo.svg",
          description: null,
          icon: null,
          inputs: null,
          availability: null,
          machineInputs: { region: "us-east" },
          machineAcceptsEmptyInputs: false,
          machineProviderPluginId: "plugin-mach",
          extraIgnored: 123,
          requires: { ...BASE_PROVIDER.requires, extraReq: true },
          availabilityExtra: "ignored",
        },
      ],
      [
        {
          ...BASE_PROVIDER,
          machineInputs: null,
          availability: {
            status: "available",
            extraAvail: "stripped",
          },
        },
      ],
      null,
      {},
      "not-array",
      [{ ...BASE_PROVIDER, id: "" }],
      [{ ...BASE_PROVIDER, displayName: "" }],
      [{ ...BASE_PROVIDER, pluginId: "" }],
      [{ ...BASE_PROVIDER, description: "" }],
      [{ ...BASE_PROVIDER, icon: "" }],
      [{ ...BASE_PROVIDER, logoUrl: "" }],
      [{ ...BASE_PROVIDER, machineProviderId: "" }],
      [{ ...BASE_PROVIDER, environmentProviderId: "" }],
      [{ ...BASE_PROVIDER, machineProviderPluginId: "" }],
      [{ ...BASE_PROVIDER, machineAcceptsEmptyInputs: "yes" }],
      [{ ...BASE_PROVIDER, acceptsEmptyInputs: 1 }],
      [{ ...BASE_PROVIDER, requires: { projectCheckout: true } }],
      [{ ...BASE_PROVIDER, inputs: undefined }],
      [{ ...BASE_PROVIDER, inputs: Number.NaN }],
      [{ ...BASE_PROVIDER, machineInputs: Number.POSITIVE_INFINITY }],
      [
        {
          ...BASE_PROVIDER,
          availability: { status: "setup-required", message: "" },
        },
      ],
      [{ ...BASE_PROVIDER, availability: { status: "unknown" } }],
      [{ ...BASE_PROVIDER, machineAvailability: { "": null } }],
      [
        {
          ...BASE_PROVIDER,
          machineAvailability: { host_1: { status: "unavailable" } },
        },
      ],
      [{ ...BASE_PROVIDER, machineAvailability: null }],
    ];

    for (const candidate of cases) {
      const expected = zodListSchema.safeParse(candidate);
      const actual = parseCachedEnvironmentProviderList(candidate);
      const label = JSON.stringify(candidate);
      if (expected.success) {
        expect(actual, label).toEqual(expected.data);
      } else {
        expect(actual, label).toBeNull();
      }
    }
  });

  it("reads and writes valid cached lists and rejects corrupted entries", () => {
    const key = environmentProviderListCacheKey({
      projectId: "proj_1",
      hostId: null,
    });
    expect(key).toBe("bb.environment-provider-list.1.proj_1.-");
    const valid = zodListSchema.parse([BASE_PROVIDER]);
    writeCachedEnvironmentProviderList(key, valid);
    expect(readCachedEnvironmentProviderList(key)).toEqual(valid);

    window.localStorage.setItem(key, JSON.stringify([{ bad: true }]));
    expect(readCachedEnvironmentProviderList(key)).toBeNull();
  });
});
