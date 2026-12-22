/** The error shape this needs (an ApiError, without importing the class here). */
export interface FailureLike {
  kind?: string;
  status?: number;
  message?: string;
}

/**
 * Did a failed scan / undo certainly count nothing? The backend looks for the
 * request's key first, so a 404 or 409 answers for this send AND every earlier
 * one with the same key: had one of them counted, the answer would be its
 * recorded result. A validation error never reaches the counter.
 *
 * Anything else (no answer, a timeout, 5xx, an unparseable body, a sign-in or
 * rate-limit refusal) leaves the outcome UNKNOWN and is never reported as
 * "nothing counted": an earlier send may have counted.
 */
export function fulfillmentFailureIsDefinitive(error: FailureLike | null | undefined): boolean {
  if (!error || error.kind === "network" || error.kind === "parse") return false;
  if (error.status === 404 || error.status === 409) return true;
  return error.status === 422 && error.message === "Validation error";
}
