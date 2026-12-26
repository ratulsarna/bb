import { z } from "zod";
import { experimentKeys } from "./experiments-defaults.js";

export {
  defaultExperiments,
  earlyAdopterExperiments,
  experimentKeys,
  isExperimentKey,
  type ExperimentKey,
  type Experiments,
  type ExperimentUpdates,
} from "./experiments-defaults.js";

export const experimentKeySchema = z.enum(experimentKeys);

export const experimentsSchema = z.record(experimentKeySchema, z.boolean());

export const experimentUpdatesSchema = z.partialRecord(
  experimentKeySchema,
  z.boolean(),
);
