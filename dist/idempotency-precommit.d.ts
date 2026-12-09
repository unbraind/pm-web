import type { Response } from "express";
/** Mark a failure only after proving no mutation committed (for example, confirmed rollback before COMMIT was attempted). */
export declare function markIdempotencyPreCommitFailure(res: Response): void;
/** Report whether a handler proved that this response failed before any mutation could commit. */
export declare function isIdempotencyPreCommitFailure(res: Response): boolean;
