import { z } from "zod";
import { ACTIVE_TURN_DISPLAY_VALUES } from "./active-turn-display-defaults.js";

export {
  ACTIVE_TURN_DISPLAY_VALUES,
  DEFAULT_ACTIVE_TURN_DISPLAY,
  type ActiveTurnDisplay,
} from "./active-turn-display-defaults.js";

export const activeTurnDisplaySchema = z.enum(ACTIVE_TURN_DISPLAY_VALUES);
