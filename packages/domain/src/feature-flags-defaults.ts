import type { FeatureFlags } from "./feature-flags.js";

export const defaultFeatureFlags: FeatureFlags = {
  placeholder: false,
  initiatorTelemetry: true,
  timelineWindowEventBudget: 1_500,
};
