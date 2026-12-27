import { parseApplicationUrl } from "./application-url.js";

export const APPLICATION_LINK_APPROVALS_STORAGE_KEY =
  "bb.applicationLinkApprovals.v1";

const APPLICATION_LINK_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/u;
const APPLICATION_LINK_SCHEME_MAX_LENGTH = 100;
const APPLICATION_LINK_APPROVALS_MAX_SCHEMES = 256;

export function isValidApplicationLinkScheme(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= APPLICATION_LINK_SCHEME_MAX_LENGTH &&
    APPLICATION_LINK_SCHEME_PATTERN.test(value) &&
    parseApplicationUrl(`${value}:`) !== null
  );
}

function parseApplicationLinkScheme(scheme: string): string {
  if (!isValidApplicationLinkScheme(scheme)) {
    throw new Error(`Invalid application link scheme: ${scheme}`);
  }
  return scheme;
}

function parseApplicationLinkApprovalsList(schemes: unknown): string[] | null {
  if (
    !Array.isArray(schemes) ||
    schemes.length > APPLICATION_LINK_APPROVALS_MAX_SCHEMES
  ) {
    return null;
  }
  for (const item of schemes) {
    if (!isValidApplicationLinkScheme(item)) return null;
  }
  return schemes;
}

function parseApplicationLinkApprovalsState(
  value: unknown,
): { revision: number; schemes: string[] } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const revision = record.revision;
  if (
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    return null;
  }
  const schemes = parseApplicationLinkApprovalsList(record.schemes);
  if (schemes === null) return null;
  return { revision, schemes };
}

export function createApplicationLinkApprovals(storage: {
  read(): string | null;
  write(value: string): void;
}): ApplicationLinkApprovals {
  const read = (): { revision: number; schemes: string[] } => {
    const raw = storage.read();
    try {
      const parsed = parseApplicationLinkApprovalsState(
        raw === null ? null : JSON.parse(raw),
      );
      if (parsed !== null) return parsed;
    } catch {}
    return { revision: 0, schemes: [] };
  };
  return {
    list: () => [...new Set(read().schemes)].sort(),
    revision: () => read().revision,
    allow(scheme: string, expectedRevision: number) {
      const valid = parseApplicationLinkScheme(scheme);
      const current = read();
      if (
        current.revision !== expectedRevision ||
        current.schemes.includes(valid)
      )
        return;
      const nextSchemes = [...current.schemes, valid];
      if (nextSchemes.length > APPLICATION_LINK_APPROVALS_MAX_SCHEMES) {
        throw new Error("Too many approved application link schemes");
      }
      storage.write(
        JSON.stringify({
          revision: current.revision + 1,
          schemes: nextSchemes,
        }),
      );
    },
    revoke(scheme: string | null) {
      if (scheme !== null) parseApplicationLinkScheme(scheme);
      const current = read();
      storage.write(
        JSON.stringify({
          revision: current.revision + 1,
          schemes:
            scheme === null
              ? []
              : current.schemes.filter((item) => item !== scheme),
        }),
      );
    },
  };
}

export interface ApplicationLinkApprovals {
  list(): string[];
  revision(): number;
  allow(scheme: string, expectedRevision: number): void | Promise<void>;
  revoke(scheme: string | null): void | Promise<void>;
}
