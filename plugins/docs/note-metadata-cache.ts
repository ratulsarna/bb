import { stat } from "node:fs/promises";
import type Database from "better-sqlite3";
import { isRecord } from "./markdown-document.js";

export const NOTE_METADATA_CACHE_MIGRATION = `CREATE TABLE IF NOT EXISTS note_metadata_cache (
  vault_id TEXT NOT NULL,
  path TEXT NOT NULL,
  mtime_ms REAL NOT NULL,
  size_bytes INTEGER NOT NULL,
  title TEXT NOT NULL,
  preview TEXT NOT NULL,
  modified_at_ms REAL NOT NULL,
  sha256 TEXT,
  PRIMARY KEY (vault_id, path)
)`;

export interface CachedNoteMetadata {
  path: string;
  mtimeMs: number;
  sizeBytes: number;
  title: string;
  preview: string;
  modifiedAtMs: number;
  sha256: string | null;
}

export interface LocalFileStat {
  mtimeMs: number;
  size: number;
}

export async function statLocalFile(
  filePath: string,
): Promise<LocalFileStat | null> {
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) return null;
    return { mtimeMs: stats.mtimeMs, size: stats.size };
  } catch {
    return null;
  }
}

export function cachedEntrySignature(entry: CachedNoteMetadata): string {
  return entry.sha256
    ? `sig:${entry.modifiedAtMs}:${entry.sizeBytes}:${entry.sha256}`
    : `sig:${entry.modifiedAtMs}:${entry.sizeBytes}`;
}

export function localStatSignature(stats: LocalFileStat): string {
  return `stat:${stats.mtimeMs}:${stats.size}`;
}

function parseCachedRow(value: unknown): CachedNoteMetadata | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.path !== "string" ||
    typeof value.mtime_ms !== "number" ||
    !Number.isFinite(value.mtime_ms) ||
    typeof value.size_bytes !== "number" ||
    !Number.isFinite(value.size_bytes) ||
    typeof value.title !== "string" ||
    typeof value.preview !== "string" ||
    typeof value.modified_at_ms !== "number" ||
    !Number.isFinite(value.modified_at_ms)
  ) {
    return null;
  }
  const sha256 = typeof value.sha256 === "string" ? value.sha256 : null;
  return {
    path: value.path,
    mtimeMs: value.mtime_ms,
    sizeBytes: value.size_bytes,
    title: value.title,
    preview: value.preview,
    modifiedAtMs: value.modified_at_ms,
    sha256,
  };
}

export interface NoteMetadataCache {
  loadVault(vaultId: string): Map<string, CachedNoteMetadata>;
  upsert(vaultId: string, entry: CachedNoteMetadata): void;
  syncBatch(
    vaultId: string,
    upserts: readonly CachedNoteMetadata[],
    removals: readonly string[],
  ): void;
  deletePath(vaultId: string, relativePath: string): void;
  deleteSubtree(vaultId: string, relativePath: string): void;
  clearVault(vaultId: string): void;
}

export function createNoteMetadataCache(
  db: Database.Database,
): NoteMetadataCache {
  const selectVaultStmt = db.prepare(
    "SELECT path, mtime_ms, size_bytes, title, preview, modified_at_ms, sha256 FROM note_metadata_cache WHERE vault_id = ?",
  );
  const upsertStmt = db.prepare(
    "INSERT INTO note_metadata_cache (vault_id, path, mtime_ms, size_bytes, title, preview, modified_at_ms, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(vault_id, path) DO UPDATE SET mtime_ms = excluded.mtime_ms, size_bytes = excluded.size_bytes, title = excluded.title, preview = excluded.preview, modified_at_ms = excluded.modified_at_ms, sha256 = excluded.sha256",
  );
  const deleteOneStmt = db.prepare(
    "DELETE FROM note_metadata_cache WHERE vault_id = ? AND path = ?",
  );
  const deleteSubtreeStmt = db.prepare(
    "DELETE FROM note_metadata_cache WHERE vault_id = ? AND (path = ? OR substr(path, 1, length(?)) = ?)",
  );
  const deleteVaultStmt = db.prepare(
    "DELETE FROM note_metadata_cache WHERE vault_id = ?",
  );

  const syncTransaction = db.transaction(
    (
      vaultId: string,
      upserts: readonly CachedNoteMetadata[],
      removals: readonly string[],
    ) => {
      for (const entry of upserts) {
        upsertStmt.run(
          vaultId,
          entry.path,
          entry.mtimeMs,
          entry.sizeBytes,
          entry.title,
          entry.preview,
          entry.modifiedAtMs,
          entry.sha256,
        );
      }
      for (const relativePath of removals) {
        deleteOneStmt.run(vaultId, relativePath);
      }
    },
  );

  return {
    loadVault(vaultId) {
      const result = new Map<string, CachedNoteMetadata>();
      for (const row of selectVaultStmt.all(vaultId)) {
        const parsed = parseCachedRow(row);
        if (parsed) result.set(parsed.path, parsed);
      }
      return result;
    },
    upsert(vaultId, entry) {
      upsertStmt.run(
        vaultId,
        entry.path,
        entry.mtimeMs,
        entry.sizeBytes,
        entry.title,
        entry.preview,
        entry.modifiedAtMs,
        entry.sha256,
      );
    },
    syncBatch(vaultId, upserts, removals) {
      if (upserts.length === 0 && removals.length === 0) return;
      syncTransaction(vaultId, upserts, removals);
    },
    deletePath(vaultId, relativePath) {
      deleteOneStmt.run(vaultId, relativePath);
    },
    deleteSubtree(vaultId, relativePath) {
      const prefix = `${relativePath}/`;
      deleteSubtreeStmt.run(vaultId, relativePath, prefix, prefix);
    },
    clearVault(vaultId) {
      deleteVaultStmt.run(vaultId);
    },
  };
}
