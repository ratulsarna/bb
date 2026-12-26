import { z } from "zod";
import { PLUGIN_ID_PATTERN } from "./plugin-ids.js";

export {
  CORE_PLUGIN_DIRECTORIES,
  CORE_PLUGIN_ID,
  GIT_PLUGIN_ID,
  PLUGIN_ID_PATTERN,
  RETIRED_PLUGIN_SUCCESSORS,
  derivePluginId,
  isPluginId,
  pathWithRetiredPluginIdsReplaced,
} from "./plugin-ids.js";

export const pluginIdSchema = z.string().regex(PLUGIN_ID_PATTERN);
