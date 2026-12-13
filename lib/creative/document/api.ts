import { apiError } from "@/lib/api/response";
import {
  isCreativeRevisionConflict,
  isCreativeStoreUnavailable,
} from "@/lib/creative/document/store";

export function creativeApiError(error: unknown) {
  if (isCreativeStoreUnavailable(error)) {
    return apiError(
      error instanceof Error ? error.message : "Creative Center migration required.",
      503
    );
  }
  if (isCreativeRevisionConflict(error)) {
    return apiError(
      error instanceof Error ? error.message : "Revision conflict.",
      409
    );
  }
  const message = error instanceof Error ? error.message : "Creative Center request failed.";
  const status = /not found/i.test(message)
    ? 404
    : /failed validation/i.test(message)
      ? 422
      : /belong|authori|confirmed|required|cannot/i.test(message)
        ? 400
        : 500;
  return apiError(message, status);
}
