import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { QUERY_CURSOR_CONTRACT } from "@unbrained/pm-cli/sdk";

const secret = process.env.JWT_SECRET ?? randomBytes(32);
const MAC_BYTES = 32;
/** The SDK cursor plus its opaque fixed-width binding authentication. */
export const PROJECT_CURSOR_MAX_LENGTH = Math.ceil((QUERY_CURSOR_CONTRACT.max_length + MAC_BYTES) * 4 / 3);

/** Safe browser refusal for a cursor from another grant, provider binding or query. */
export class ProjectQueryCursorError extends Error {
  /** Never disclose which part of the cursor scope differed. */
  constructor() { super("Pagination cursor is invalid for this project read. Restart from the first page."); }
}

/** Authenticate the opaque cursor without serializing grant or provider coordinates. */
function sign(scope: string, query: unknown, cursor: Buffer): Buffer {
  return createHmac("sha256", secret).update(JSON.stringify(["pm-web-project-query/v1", scope, query])).update(cursor).digest();
}

/** Wrap only nonterminal SDK continuations. */
export function bindProjectCursor<T extends object>(scope: string, query: unknown, result: T): T {
  if (!("next_cursor" in result) || typeof result.next_cursor !== "string" || !result.next_cursor) return result;
  const cursor = Buffer.from(result.next_cursor, "ascii");
  return { ...result, next_cursor: Buffer.concat([sign(scope, query, cursor), cursor]).toString("base64url") };
}

/** Verify the current grant and query before dispatching any continuation. */
export function openProjectCursor(scope: string, query: unknown, token?: string): string | undefined {
  if (!token) return undefined;
  const bytes = Buffer.from(token, "base64url");
  const cursor = bytes.subarray(MAC_BYTES);
  if (token.length > PROJECT_CURSOR_MAX_LENGTH || bytes.toString("base64url") !== token ||
    cursor.length === 0 || cursor.length > QUERY_CURSOR_CONTRACT.max_length ||
    !timingSafeEqual(bytes.subarray(0, MAC_BYTES), sign(scope, query, cursor))) throw new ProjectQueryCursorError();
  return cursor.toString("ascii");
}
