import type {
  ApprovalInteractionLifecycle,
  ApprovalInteractionOutcome,
  ApprovalPendingInteraction,
  ApprovalPendingInteractionPayload,
  ApprovalPendingInteractionResolution,
  InteractionLifecycle,
  PendingInteraction,
  PendingInteractionPayload,
  PendingInteractionResolution,
  PluginExtensionInteractionRequestPayload,
  PluginExtensionInteractionResolution,
  PluginExtensionPendingInteraction,
  PluginInteractionLifecycle,
  PluginPendingInteraction,
  PluginPendingInteractionPayload,
  PluginPendingInteractionResolution,
  ProviderInteractionOutcome,
  UserQuestionInteractionLifecycle,
  UserQuestionPendingInteraction,
  UserQuestionPendingInteractionPayload,
  UserQuestionPendingInteractionResolution,
} from "./pending-interactions.js";
import { isExtensionKind } from "./provider-extension-kind-helpers.js";

type AnyPendingInteractionPayload =
  | PendingInteractionPayload
  | PluginPendingInteractionPayload;

export function isApprovalPendingInteractionPayload(
  payload: AnyPendingInteractionPayload,
): payload is ApprovalPendingInteractionPayload {
  return payload.kind === "approval";
}

export function isUserQuestionPendingInteractionPayload(
  payload: AnyPendingInteractionPayload,
): payload is UserQuestionPendingInteractionPayload {
  return payload.kind === "user_question";
}

export function isPluginPendingInteractionPayload(
  payload: AnyPendingInteractionPayload,
): payload is PluginPendingInteractionPayload {
  return payload.kind === "plugin";
}

export function isPluginExtensionInteractionRequestPayload(
  payload: AnyPendingInteractionPayload,
): payload is PluginExtensionInteractionRequestPayload {
  return isExtensionKind(payload.kind);
}

export function isApprovalPendingInteractionResolution(
  resolution: PendingInteractionResolution,
): resolution is ApprovalPendingInteractionResolution {
  return "decision" in resolution;
}

export function isUserQuestionPendingInteractionResolution(
  resolution: PendingInteractionResolution,
): resolution is UserQuestionPendingInteractionResolution {
  return "kind" in resolution && resolution.kind === "user_answer";
}

export function isPluginPendingInteractionResolution(
  resolution: PendingInteractionResolution,
): resolution is PluginPendingInteractionResolution {
  return "kind" in resolution && resolution.kind === "plugin_submitted";
}

export function isPluginExtensionInteractionResolution(
  resolution: PendingInteractionResolution,
): resolution is PluginExtensionInteractionResolution {
  return "kind" in resolution && resolution.kind === "request_answer";
}

export function isApprovalInteractionOutcome(
  outcome: ProviderInteractionOutcome,
): outcome is ApprovalInteractionOutcome {
  return outcome.payload.kind === "approval";
}

export function isPluginPendingInteraction(
  interaction: PendingInteraction,
): interaction is PluginPendingInteraction {
  return interaction.payload.kind === "plugin";
}

export function isApprovalPendingInteraction(
  interaction: PendingInteraction,
): interaction is ApprovalPendingInteraction {
  return interaction.payload.kind === "approval";
}

export function isUserQuestionPendingInteraction(
  interaction: PendingInteraction,
): interaction is UserQuestionPendingInteraction {
  return interaction.payload.kind === "user_question";
}

export function isPluginExtensionPendingInteraction(
  interaction: PendingInteraction,
): interaction is PluginExtensionPendingInteraction {
  return isExtensionKind(interaction.payload.kind);
}

export function isApprovalInteractionLifecycle(
  lifecycle: InteractionLifecycle,
): lifecycle is ApprovalInteractionLifecycle {
  return lifecycle.payload.kind === "approval";
}

export function isUserQuestionInteractionLifecycle(
  lifecycle: InteractionLifecycle,
): lifecycle is UserQuestionInteractionLifecycle {
  return lifecycle.payload.kind === "user_question";
}

export function isPluginInteractionLifecycle(
  lifecycle: InteractionLifecycle,
): lifecycle is PluginInteractionLifecycle {
  return lifecycle.payload.kind === "plugin";
}

export function toInteractionLifecycle(
  interaction: PendingInteraction,
): InteractionLifecycle {
  const base = {
    id: interaction.id,
    status: interaction.status,
    statusReason: interaction.statusReason,
  };
  if (isPluginPendingInteraction(interaction)) {
    const { data: _data, ...payload } = interaction.payload;
    return {
      ...base,
      origin: interaction.origin,
      payload,
      resolution: interaction.resolution,
    };
  }
  const origin = {
    kind: "provider" as const,
    providerId: interaction.providerId,
    providerRequestId: interaction.providerRequestId,
  };
  if (isApprovalPendingInteraction(interaction)) {
    const { availableDecisions: _availableDecisions, ...payload } =
      interaction.payload;
    return {
      ...base,
      origin,
      payload,
      resolution: interaction.resolution,
    };
  }
  if (isUserQuestionPendingInteraction(interaction)) {
    return {
      ...base,
      origin,
      payload: interaction.payload,
      resolution: interaction.resolution,
    };
  }
  return {
    ...base,
    origin,
    payload: {
      kind: interaction.payload.kind,
      title: interaction.payload.title,
    },
    resolution:
      interaction.resolution === null ? null : { kind: "request_answer" },
  };
}
