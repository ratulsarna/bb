import { z } from "zod";
import { parseApplicationUrl } from "./application-url.js";

export {
  APPLICATION_LINK_APPROVALS_STORAGE_KEY,
  createApplicationLinkApprovals,
  isValidApplicationLinkScheme,
  type ApplicationLinkApprovals,
} from "./application-link-approvals-store.js";

export const applicationLinkSchemeSchema = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9+.-]*$/u)
  .refine((scheme) => parseApplicationUrl(`${scheme}:`) !== null);
export const applicationLinkApprovalsSchema = z
  .array(applicationLinkSchemeSchema)
  .max(256);
