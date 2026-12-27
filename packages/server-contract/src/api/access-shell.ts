import { z } from "zod";

export const APP_SHELL_ACCESS_ELEMENT_ID = "bb-access";

export const appShellAccessStateSchema = z
  .object({ authenticated: z.boolean() })
  .strict();
export type AppShellAccessState = z.infer<typeof appShellAccessStateSchema>;

export const ACCESS_UNAUTHENTICATED_ERROR_CODE = "unauthenticated";
export const ACCESS_CREDENTIAL_REQUIRES_HTTPS_ERROR_CODE =
  "credential_requires_https";
export const ACCESS_SIGN_IN_THIS_DEVICE_FIRST_ERROR_CODE =
  "sign_in_this_device_first";
