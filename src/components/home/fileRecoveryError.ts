import { getErrorMessage } from "../../lib/errors";

export function fileRecoveryError(reason: unknown, action: string) {
  const detail = getErrorMessage(reason, "");
  return /[一-龥]/.test(detail) ? detail : action;
}
