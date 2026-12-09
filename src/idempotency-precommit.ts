import type { Response } from "express";

/** Handler assertions are process-local and cannot be forged through request headers. */
const preCommitFailures = new WeakSet<Response>();

/** Mark a failure only after proving no mutation committed (for example, confirmed rollback before COMMIT was attempted). */
export function markIdempotencyPreCommitFailure(res: Response): void {
  preCommitFailures.add(res);
}

/** Report whether a handler proved that this response failed before any mutation could commit. */
export function isIdempotencyPreCommitFailure(res: Response): boolean {
  return preCommitFailures.has(res);
}
