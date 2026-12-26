import { describe, expect, it, vi } from "vitest";
import {
  getPluginMarketplace,
  getPluginMarketplaceManifestJson,
  getPluginMarketplaceMetadata,
  listPluginMarketplaceMetadata,
  upsertPluginMarketplace,
} from "../../src/data/plugin-marketplaces.js";
import { createMigratedConnection } from "../../src/testing.js";

describe("plugin marketplace metadata queries", () => {
  it("omits manifest_json and stats_json in metadata queries and loads manifest_json on demand", () => {
    const db = createMigratedConnection();
    const manifestJson = JSON.stringify({
      schemaVersion: 2,
      name: "bb-community",
      displayName: "bb Community",
      plugins: [],
    });
    const statsJson = JSON.stringify({ downloads: { demo: 42 } });

    upsertPluginMarketplace(db, {
      name: "bb-community",
      sourceKind: "https",
      manifestUrl: "https://marketplace.example.test/manifest.json",
      sourceGitRef: null,
      sourceGitSubdirectory: null,
      sourceGitCommit: null,
      manifestJson,
      statsJson,
      etag: '"v1"',
      lastModified: null,
      lastSuccessfulRefreshAt: 100,
      lastAttemptedRefreshAt: 100,
      lastError: null,
    });

    const executedSql: string[] = [];
    const originalPrepare = db.$client.prepare.bind(db.$client);
    const prepareSpy = vi
      .spyOn(db.$client, "prepare")
      .mockImplementation(((source: string) => {
        executedSql.push(source);
        return originalPrepare(source);
      }) as typeof db.$client.prepare);

    try {
      const listed = listPluginMarketplaceMetadata(db);
      const single = getPluginMarketplaceMetadata(db, "bb-community");

      expect(listed).toHaveLength(1);
      expect(single).toMatchObject({
        name: "bb-community",
        sourceKind: "https",
        manifestUrl: "https://marketplace.example.test/manifest.json",
        etag: '"v1"',
        enabled: true,
      });
      expect("manifestJson" in (listed[0] ?? {})).toBe(false);
      expect("statsJson" in (listed[0] ?? {})).toBe(false);
      expect("manifestJson" in (single ?? {})).toBe(false);
      expect("statsJson" in (single ?? {})).toBe(false);

      expect(executedSql.length).toBeGreaterThanOrEqual(2);
      for (const query of executedSql) {
        expect(query).not.toContain("manifest_json");
        expect(query).not.toContain("stats_json");
      }
    } finally {
      prepareSpy.mockRestore();
    }

    expect(getPluginMarketplaceManifestJson(db, "bb-community")).toBe(
      manifestJson,
    );
    expect(getPluginMarketplaceManifestJson(db, "missing")).toBeUndefined();
    expect(getPluginMarketplace(db, "bb-community")?.statsJson).toBe(statsJson);
  });

  it("strictly advances updatedAt on conflict even within the same millisecond", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_700_000_000_000);
      const db = createMigratedConnection();
      const base = {
        name: "acme",
        sourceKind: "https" as const,
        manifestUrl: "https://acme.example.test/manifest.json",
        sourceGitRef: null,
        sourceGitSubdirectory: null,
        sourceGitCommit: null,
        statsJson: null,
        etag: null,
        lastModified: null,
        lastSuccessfulRefreshAt: 1,
        lastAttemptedRefreshAt: 1,
        lastError: null,
      };

      const first = upsertPluginMarketplace(db, {
        ...base,
        manifestJson: JSON.stringify({ version: 1 }),
      });
      const second = upsertPluginMarketplace(db, {
        ...base,
        manifestJson: JSON.stringify({ version: 2 }),
      });

      expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
      expect(getPluginMarketplaceManifestJson(db, "acme")).toBe(
        JSON.stringify({ version: 2 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
