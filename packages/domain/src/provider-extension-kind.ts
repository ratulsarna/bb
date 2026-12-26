import { z } from "zod";
import { isExtensionKind } from "./provider-extension-kind-helpers.js";

export {
  EXTENSION_KIND_PATTERN,
  isExtensionKind,
  parseExtensionKind,
  type ExtensionKind,
} from "./provider-extension-kind-helpers.js";

export const extensionKindSchema = z.string().refine(isExtensionKind, {
  message:
    'extension kinds are "<pluginId>/<name>" (lowercase letters, digits, and "-")',
});
