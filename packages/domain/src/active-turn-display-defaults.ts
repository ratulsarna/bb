export const ACTIVE_TURN_DISPLAY_VALUES = ["rows", "rollup"] as const;

export type ActiveTurnDisplay = (typeof ACTIVE_TURN_DISPLAY_VALUES)[number];

export const DEFAULT_ACTIVE_TURN_DISPLAY: ActiveTurnDisplay = "rows";
