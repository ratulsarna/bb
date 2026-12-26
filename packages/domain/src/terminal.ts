import { z } from "zod";
import {
  TERMINAL_COLS_MAX,
  TERMINAL_DATA_MAX_BASE64_LENGTH,
  TERMINAL_DATA_MAX_BYTES,
  TERMINAL_ROWS_MAX,
  getTerminalBase64DecodedByteLength,
  terminalSessionCloseReasonValues,
  terminalSessionStatusValues,
} from "./terminal-helpers.js";

export {
  TERMINAL_COLS_MAX,
  TERMINAL_DATA_MAX_BASE64_LENGTH,
  TERMINAL_DATA_MAX_BYTES,
  TERMINAL_ROWS_MAX,
  getTerminalBase64DecodedByteLength,
  isActiveTerminalSessionStatus,
  type TerminalSessionCloseReason,
  type TerminalSessionStatus,
} from "./terminal-helpers.js";

const terminalBase64DataPattern =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

export const terminalSessionStatusSchema = z.enum(terminalSessionStatusValues);

export const terminalSessionCloseReasonSchema = z.enum(
  terminalSessionCloseReasonValues,
);

export const terminalColsSchema = z
  .number()
  .int()
  .positive()
  .max(TERMINAL_COLS_MAX);
export const terminalRowsSchema = z
  .number()
  .int()
  .positive()
  .max(TERMINAL_ROWS_MAX);
export const terminalDataBase64Schema = z
  .string()
  .min(1)
  .max(TERMINAL_DATA_MAX_BASE64_LENGTH)
  .regex(terminalBase64DataPattern)
  .refine(
    (value) =>
      getTerminalBase64DecodedByteLength(value) <= TERMINAL_DATA_MAX_BYTES,
    {
      message: `Terminal data must decode to ${TERMINAL_DATA_MAX_BYTES} bytes or less`,
    },
  );
