import type {
  ComposerDraftReplacement,
  ComposerDraftSnapshot,
  ComposerSelection,
  PluginComposerApi,
} from "@get-bb/plugin-sdk";
import {
  appendComposerDraft,
  appendQuoteAndAttachmentsToDraft,
  createComposerHandleBinding,
  createComposerDraftActions,
  OFF_SCREEN_EDITOR_STATE,
  type ComposerHandleBinding,
  type ComposerHandleController,
  type ComposerHandleTarget,
} from "@get-bb/plugin-sdk/internal/composer-handle";
import type { JsonValue, PermissionMode } from "@bb/domain";
import type { CreateThreadEnvironmentArgs } from "@bb/server-contract/shared";
import {
  composerMentionFromPromptTextMention,
  promptTextMentionFromComposerMention,
  type PromptDraftState,
} from "@bb/client-core";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import { subscribeComposerSubmitted } from "./composer-submissions";
import { mentionText } from "./initial-prompt-seed";
import {
  getComposerEditorBridge,
  subscribeComposerEditorBridge,
} from "./composer-editor-registry";

export type ComposerSource = Pick<
  PluginComposerHost,
  | "scope"
  | "textEffectKey"
  | "getCurrent"
  | "setDraft"
  | "isAvailable"
  | "focus"
  | "setSelection"
  | "getSelection"
  | "subscribeSelection"
>;

type ComposerLifecycle = Pick<
  ComposerHandleController,
  "setTextEffect" | "setInputLock" | "onSubmitted"
>;

const PERMISSION_MODES: ReadonlySet<string> = new Set<PermissionMode>([
  "accept-edits",
  "auto",
  "full",
]);

const GIT_BRANCH_FORBIDDEN_CHAR_PATTERN = /[\u0000-\u001f\u007f\\:~^?*\[]/u;
const GIT_BRANCH_WHITESPACE_PATTERN = /[ \t]/u;
const GIT_RESERVED_BRANCH_NAMES = new Set([
  "AUTO_MERGE",
  "BISECT_HEAD",
  "CHERRY_PICK_HEAD",
  "FETCH_HEAD",
  "HEAD",
  "MERGE_HEAD",
  "ORIG_HEAD",
  "REVERT_HEAD",
]);

const WINDOWS_DRIVE_PATH_PATTERN = /^([A-Za-z]):(?:[\\/]+|$)/u;
const WINDOWS_UNC_PATH_PATTERN =
  /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]+|$)/u;
const WINDOWS_SEPARATOR_PATTERN = /[\\/]+/u;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isValidGitBranchName(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const components = value.split("/");
  return (
    value.length > 0 &&
    value.trim().length > 0 &&
    !value.startsWith("-") &&
    !value.startsWith("/") &&
    value !== "@" &&
    !GIT_RESERVED_BRANCH_NAMES.has(value) &&
    !GIT_BRANCH_FORBIDDEN_CHAR_PATTERN.test(value) &&
    !GIT_BRANCH_WHITESPACE_PATTERN.test(value) &&
    !value.includes("..") &&
    !value.includes("@{") &&
    !value.includes("//") &&
    !value.endsWith("/") &&
    !value.endsWith(".") &&
    components.every(
      (component) =>
        component.length > 0 &&
        !component.startsWith(".") &&
        !component.endsWith(".lock"),
    )
  );
}

function canonicalizeHostPath(path: string): string {
  const drive = WINDOWS_DRIVE_PATH_PATTERN.exec(path);
  let windowsRoot: string | null = null;
  let relativePath = "";
  if (drive) {
    windowsRoot = `${(drive[1] ?? "").toUpperCase()}:\\`;
    relativePath = path.slice(drive[0].length);
  } else {
    const unc = WINDOWS_UNC_PATH_PATTERN.exec(path);
    if (unc) {
      windowsRoot = `\\\\${unc[1] ?? ""}\\${unc[2] ?? ""}\\`;
      relativePath = path.slice(unc[0].length);
    }
  }
  if (windowsRoot !== null) {
    const segments: string[] = [];
    for (const segment of relativePath.split(WINDOWS_SEPARATOR_PATTERN)) {
      if (segment.length === 0 || segment === ".") {
        continue;
      }
      if (segment === "..") {
        segments.pop();
        continue;
      }
      segments.push(segment);
    }
    return segments.length === 0
      ? windowsRoot
      : `${windowsRoot}${segments.join("\\")}`;
  }
  if (path.startsWith("/")) {
    return path.replace(/\/+$/u, "") || "/";
  }
  return path;
}

function isValidJsonValue(
  value: unknown,
  seen: Set<object> = new Set(),
): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object" || seen.has(value)) {
    return false;
  }
  if (Array.isArray(value)) {
    seen.add(value);
    const valid = value.every((item) => isValidJsonValue(item, seen));
    seen.delete(value);
    return valid;
  }
  if (!isPlainObject(value)) {
    return false;
  }
  seen.add(value);
  for (const key of Object.keys(value)) {
    if (!isValidJsonValue(value[key], seen)) {
      seen.delete(value);
      return false;
    }
  }
  seen.delete(value);
  return true;
}

function parseCreateThreadEnvironmentArgs(
  value: unknown,
): CreateThreadEnvironmentArgs | null {
  if (!isPlainObject(value)) {
    return null;
  }
  switch (value.type) {
    case "reuse":
      return isNonEmptyString(value.environmentId)
        ? { type: "reuse", environmentId: value.environmentId }
        : null;
    case "project-default":
      return { type: "project-default" };
    case "host": {
      if (value.hostId !== undefined && !isNonEmptyString(value.hostId)) {
        return null;
      }
      if (!isPlainObject(value.workspace)) {
        return null;
      }
      const ws = value.workspace;
      if (ws.type === "personal") {
        return {
          type: "host",
          ...(value.hostId !== undefined ? { hostId: value.hostId } : {}),
          workspace: { type: "personal" },
        };
      }
      if (value.hostId === undefined) {
        return null;
      }
      if (ws.type === "unmanaged") {
        let path: string | null;
        if (ws.path === null) {
          path = null;
        } else if (isNonEmptyString(ws.path)) {
          path = canonicalizeHostPath(ws.path);
        } else {
          return null;
        }
        let branch:
          | { kind: "existing"; name: string }
          | { kind: "new"; baseBranch: string }
          | undefined;
        if (ws.branch !== undefined) {
          if (
            !isPlainObject(ws.branch) ||
            Object.keys(ws.branch).length !== 2
          ) {
            return null;
          }
          if (
            ws.branch.kind === "existing" &&
            isValidGitBranchName(ws.branch.name)
          ) {
            branch = { kind: "existing", name: ws.branch.name };
          } else if (
            ws.branch.kind === "new" &&
            isValidGitBranchName(ws.branch.baseBranch)
          ) {
            branch = { kind: "new", baseBranch: ws.branch.baseBranch };
          } else {
            return null;
          }
        }
        return {
          type: "host",
          hostId: value.hostId,
          workspace: {
            type: "unmanaged",
            path,
            ...(branch !== undefined ? { branch } : {}),
          },
        };
      }
      if (ws.type === "managed-worktree") {
        if (!isPlainObject(ws.baseBranch)) {
          return null;
        }
        if (ws.baseBranch.kind === "default") {
          return {
            type: "host",
            hostId: value.hostId,
            workspace: {
              type: "managed-worktree",
              baseBranch: { kind: "default" },
            },
          };
        }
        if (
          ws.baseBranch.kind === "named" &&
          isValidGitBranchName(ws.baseBranch.name)
        ) {
          return {
            type: "host",
            hostId: value.hostId,
            workspace: {
              type: "managed-worktree",
              baseBranch: { kind: "named", name: ws.baseBranch.name },
            },
          };
        }
        return null;
      }
      return null;
    }
    case "provider": {
      if (!isNonEmptyString(value.environmentProviderId)) {
        return null;
      }
      const rawInputs = value.inputs === undefined ? null : value.inputs;
      if (rawInputs !== null && !isValidJsonValue(rawInputs)) {
        return null;
      }
      let machine:
        | { type: "existing"; hostId: string }
        | { type: "new"; machineProviderId: string; inputs: JsonValue | null }
        | undefined;
      if (value.machine !== undefined) {
        if (!isPlainObject(value.machine)) {
          return null;
        }
        if (
          value.machine.type === "existing" &&
          isNonEmptyString(value.machine.hostId)
        ) {
          machine = { type: "existing", hostId: value.machine.hostId };
        } else if (
          value.machine.type === "new" &&
          isNonEmptyString(value.machine.machineProviderId)
        ) {
          const rawMachineInputs =
            value.machine.inputs === undefined ? null : value.machine.inputs;
          if (
            rawMachineInputs !== null &&
            !isValidJsonValue(rawMachineInputs)
          ) {
            return null;
          }
          machine = {
            type: "new",
            machineProviderId: value.machine.machineProviderId,
            inputs: rawMachineInputs,
          };
        } else {
          return null;
        }
      }
      return {
        type: "provider",
        environmentProviderId: value.environmentProviderId,
        ...(machine !== undefined ? { machine } : {}),
        inputs: rawInputs,
      };
    }
    default:
      return null;
  }
}

export function parseComposerSelection(selection: unknown): ComposerSelection {
  if (!isPlainObject(selection)) {
    throw new Error("The selection is not valid.");
  }
  const result: ComposerSelection = {};
  if (selection.projectId !== undefined) {
    if (!isNonEmptyString(selection.projectId)) {
      throw new Error("The selection's project is not valid.");
    }
    result.projectId = selection.projectId;
  }
  if (selection.environment !== undefined) {
    const environment = parseCreateThreadEnvironmentArgs(selection.environment);
    if (environment === null) {
      throw new Error("The selection's environment is not valid.");
    }
    result.environment = environment;
  }
  if (selection.providerId !== undefined) {
    if (!isNonEmptyString(selection.providerId)) {
      throw new Error("The selection's provider is not valid.");
    }
    result.providerId = selection.providerId;
  }
  if (selection.model !== undefined) {
    if (!isNonEmptyString(selection.model)) {
      throw new Error("The selection's model is not valid.");
    }
    result.model = selection.model;
  }
  if (selection.reasoningLevel !== undefined) {
    if (!isNonEmptyString(selection.reasoningLevel)) {
      throw new Error("The selection's reasoning level is not valid.");
    }
    result.reasoningLevel = selection.reasoningLevel;
  }
  if (selection.serviceTier !== undefined) {
    if (!isNonEmptyString(selection.serviceTier)) {
      throw new Error("The selection's service tier is not valid.");
    }
    result.serviceTier = selection.serviceTier;
  }
  if (selection.permissionMode !== undefined) {
    if (
      typeof selection.permissionMode !== "string" ||
      !PERMISSION_MODES.has(selection.permissionMode)
    ) {
      throw new Error("The selection's permission mode is not valid.");
    }
    result.permissionMode = selection.permissionMode as PermissionMode;
  }
  return result;
}

const composerDrafts = new WeakMap<PromptDraftState, ComposerDraftSnapshot>();

export function composerDraftFromPromptDraft(
  draft: PromptDraftState,
): ComposerDraftSnapshot {
  const cached = composerDrafts.get(draft);
  if (cached !== undefined) return cached;
  const next: ComposerDraftSnapshot = {
    attachments: draft.attachments,
    text: draft.text,
    mentions: draft.mentions.map(composerMentionFromPromptTextMention),
  };
  composerDrafts.set(draft, next);
  return next;
}

type ComposerDraftSource = Pick<
  ComposerSource,
  "getCurrent" | "setDraft" | "focus" | "isAvailable"
>;

export function createCoreComposerActions(source: ComposerDraftSource) {
  const target = composerDraftTarget(source);
  const actions = createComposerDraftActions(() => target);
  return {
    get draft() {
      return actions.draft;
    },
    replace: actions.replace,
    focus: actions.focus,
    restoreDraft: (draft: PromptDraftState) =>
      actions.replace(composerDraftFromPromptDraft(draft)),
  };
}

function composerDraftTarget(source: ComposerDraftSource) {
  return {
    getDraft: () => composerDraftFromPromptDraft(source.getCurrent()),
    setDraft: (next: ComposerDraftReplacement) => {
      const current = source.getCurrent();
      source.setDraft({
        ...current,
        text: next.text,
        mentions: next.mentions.map(promptTextMentionFromComposerMention),
        attachments:
          next.attachments === undefined ||
          next.attachments === current.attachments
            ? current.attachments
            : [...next.attachments],
      });
    },
    isAvailable: source.isAvailable ?? (() => true),
    focus: source.focus,
  };
}

function composerHandleTarget(source: ComposerSource): ComposerHandleTarget {
  const draftTarget = composerDraftTarget(source);
  const hostSetSelection = source.setSelection;
  const key = source.textEffectKey;
  return {
    ...draftTarget,
    key,
    scope: source.scope,
    openPopup: (pluginId, id) =>
      getComposerEditorBridge(key)?.openPopup(pluginId, id) ?? false,
    closePopup: (pluginId) =>
      getComposerEditorBridge(key)?.closePopup(pluginId) ?? false,
    getAttachmentCount: () => source.getCurrent().attachments.length,
    getSelection: () => source.getSelection?.() ?? null,
    addQuote: (text) => {
      const current = source.getCurrent();
      const next = appendQuoteAndAttachmentsToDraft(current, text, []);
      if (next !== current) source.setDraft(next);
    },
    getEditorState: () =>
      getComposerEditorBridge(key)?.state ?? OFF_SCREEN_EDITOR_STATE,
    editorSubmit: (submission) =>
      getComposerEditorBridge(key)?.submit(submission) ?? null,
    subscribeEditorState: (listener) =>
      subscribeComposerEditorBridge(key, listener),
    insertAtCursor: (value, block) => {
      const bridge = getComposerEditorBridge(key);
      if (bridge === null) return false;
      const inserted = bridge.insertAtCursor(value, block);
      if (!inserted)
        draftTarget.setDraft(
          appendComposerDraft(draftTarget.getDraft(), value, block),
        );
      return true;
    },
    ...(hostSetSelection !== undefined
      ? {
          setSelection: (selection: ComposerSelection) =>
            hostSetSelection(parseComposerSelection(selection)),
        }
      : {}),
  };
}

export function composerHandleController(
  pluginId: string,
  source: ComposerSource,
  lifecycle: ComposerLifecycle,
): ComposerHandleController {
  return {
    pluginId,
    target: composerHandleTarget(source),
    mentionText,
    ...lifecycle,
  };
}

export function detachedComposerController(
  pluginId: string,
  host: PluginComposerHost,
  caller: string,
): ComposerHandleController {
  const scope = host.scope;
  const warnNoLifecycle = (method: string) => {
    console.warn(
      `[plugin:${pluginId}] ${caller} composer.${method} has no effect; call it from a composer slot's useComposer().`,
    );
  };
  return composerHandleController(pluginId, host, {
    setTextEffect: () => warnNoLifecycle("setTextEffect"),
    setInputLock: () => warnNoLifecycle("setInputLock"),
    onSubmitted: (listener) => subscribeComposerSubmitted(scope, listener),
  });
}

const listedComposerBindings = new Map<
  string,
  Map<string, ComposerHandleBinding>
>();

export function listedComposerHandles(
  pluginId: string,
  hosts: readonly PluginComposerHost[],
): readonly PluginComposerApi[] {
  const previous = listedComposerBindings.get(pluginId) ?? new Map();
  const next = new Map<string, ComposerHandleBinding>();
  const handles = hosts.map((host) => {
    const controller = detachedComposerController(
      pluginId,
      host,
      "useComposers()",
    );
    const existing = previous.get(host.textEffectKey);
    const binding =
      existing ?? createComposerHandleBinding(host.textEffectKey, controller);
    binding.update(controller);
    next.set(host.textEffectKey, binding);
    return binding.handle;
  });
  if (next.size === 0) listedComposerBindings.delete(pluginId);
  else listedComposerBindings.set(pluginId, next);
  return handles;
}
