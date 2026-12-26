export const reasoningLevelValues = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "ultracode",
  "max",
  "ultra",
] as const;
export type StandardReasoningLevel = (typeof reasoningLevelValues)[number];
export type ReasoningLevel = string;

export function isStandardReasoningLevel(
  level: ReasoningLevel,
): level is StandardReasoningLevel {
  return (reasoningLevelValues as readonly string[]).includes(level);
}

export function standardReasoningLevelRank(
  level: ReasoningLevel,
): number | null {
  const rank = (reasoningLevelValues as readonly string[]).indexOf(level);
  return rank === -1 ? null : rank;
}

export function compareReasoningLevels(
  a: ReasoningLevel,
  b: ReasoningLevel,
): number {
  const aRank = standardReasoningLevelRank(a);
  const bRank = standardReasoningLevelRank(b);
  if (aRank === null || bRank === null) {
    return aRank === bRank ? 0 : aRank === null ? 1 : -1;
  }
  return aRank - bRank;
}

export const DEFAULT_SERVICE_TIER = "default";
export type ServiceTier = string;

export const instructionModeValues = ["append", "replace"] as const;
export type InstructionMode = (typeof instructionModeValues)[number];

export const permissionModeValues = ["accept-edits", "auto", "full"] as const;
export type PermissionMode = (typeof permissionModeValues)[number];

export function permissionModeRank(permissionMode: PermissionMode): number {
  return permissionModeValues.indexOf(permissionMode);
}

export function clampPermissionModeToCeiling(args: {
  ceiling: PermissionMode;
  permissionMode: PermissionMode;
  permissionModes?: readonly PermissionMode[];
}): PermissionMode | null {
  const ceilingRank = permissionModeRank(args.ceiling);
  if (permissionModeRank(args.permissionMode) <= ceilingRank) {
    return args.permissionMode;
  }
  const supported = args.permissionModes ?? permissionModeValues;
  const allowed = supported
    .filter((mode) => permissionModeRank(mode) <= ceilingRank)
    .sort(
      (left, right) => permissionModeRank(right) - permissionModeRank(left),
    );
  return allowed[0] ?? null;
}

export const permissionEscalationValues = ["ask", "deny"] as const;
export type PermissionEscalation = (typeof permissionEscalationValues)[number];

export const runtimePermissionScopeValues = ["workspace", "full"] as const;
export type RuntimePermissionScope =
  (typeof runtimePermissionScopeValues)[number];

export const promptMentionCommandTriggerValues = ["/", "$"] as const;
export type PromptMentionCommandTrigger =
  (typeof promptMentionCommandTriggerValues)[number];
