import type { RequestHandler } from "express";
import type { LocalBoard } from "./local-board.ts";
/**
 * Turn the application into a board for one person.
 *
 * `/local/<token>` signs the browser in. Everything that manages accounts, projects, shares, extensions or GitHub links
 * is refused, because the database forgets it at the end and the workspace belongs to the user.
 */
export declare function localBoardAccess(board: LocalBoard): RequestHandler;
