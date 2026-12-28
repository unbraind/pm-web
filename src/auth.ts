import jwt from "jsonwebtoken";
import type { Request, Response } from "express";
import crypto from "node:crypto";
import { localBoard } from "./local-board.ts";

const DEV_JWT_SECRET = crypto.randomBytes(32).toString("base64url");
const JWT_SECRET = process.env.JWT_SECRET ?? (process.env.NODE_ENV === "production" ? "" : DEV_JWT_SECRET);
const JWT_EXPIRES = "30d";

/** Name of the cookie that carries the session. */
export const SESSION_COOKIE = localBoard()?.cookie ?? "pm_token";

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is required when running pm-web in production.");
}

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
export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

/** Signs the session and sets it as an httpOnly, lax cookie. A local board's cookie has no max-age, so it ends with the browser. */
export function setSessionCookie(res: Response, payload: JwtPayload): string {
  const token = signToken(payload);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    // The session of a local board ends with the board, so its cookie need not outlive the browser.
    ...(localBoard() ? {} : { maxAge: 30 * 24 * 60 * 60 * 1000 }),
  });
  return token;
}

/** Checks signature and expiry and hands back the claims; it throws rather than answer null, so callers catch. */
export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}

/** Says where a request carries its session: the Bearer header first, then the cookie, then the query string. */
export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }
  const cookie = (req as Request & { cookies?: Record<string, string> }).cookies?.[SESSION_COOKIE];
  if (cookie) return cookie;
  // Allow a `?token=` query param. Calendar clients subscribing to an .ics
  // feed cannot send cookies or an Authorization header, so the feed URL
  // carries the JWT directly. Additive — header/cookie still take precedence.
  const queryToken = (req.query as Record<string, unknown> | undefined)?.["token"];
  if (typeof queryToken === "string" && queryToken) return queryToken;
  return null;
}
