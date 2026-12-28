import type { Request, Response } from "express";
/** Name of the cookie that carries the session. */
export declare const SESSION_COOKIE: string;
/**
 * Claims encoded into a pm-web session JWT: the authenticated user's stable id
 * and email, both set by the OIDC login flow and later restored by
 * `verifyToken`.
 */
export interface JwtPayload {
    userId: string;
    email: string;
}
/** Signs a session that lasts 30 days. Outside production the secret is random per start, so tokens die with the process. */
export declare function signToken(payload: JwtPayload): string;
/** Signs the session and sets it as an httpOnly, lax cookie. A local board's cookie has no max-age, so it ends with the browser. */
export declare function setSessionCookie(res: Response, payload: JwtPayload): string;
/** Checks signature and expiry and hands back the claims; it throws rather than answer null, so callers catch. */
export declare function verifyToken(token: string): JwtPayload;
/** Says where a request carries its session: the Bearer header first, then the cookie, then the query string. */
export declare function extractToken(req: Request): string | null;
