import type { RequestHandler } from "express";
import type { Pool } from "pg";
/** Everything the server needs to show one tracker to the person who started it. */
export interface LocalBoard {
    /** Secret part of the address that signs the browser in. */
    token: string;
    userId: string;
    email: string;
    displayName: string;
    projectName: string;
    slug: string;
    prefix: string;
}
/** Environment variable that carries a {@link LocalBoard} from the command to the server process. */
export declare const LOCAL_BOARD_VARIABLE = "PM_WEB_LOCAL_BOARD";
/** Read the local board that this server process was started for, or `null` for a regular server. */
export declare function localBoard(env?: NodeJS.ProcessEnv): LocalBoard | null;
/** Turn a folder name into the slug of its project. */
export declare function localSlug(name: string): string;
/** A prepared board and the way to take it down again. */
export interface PreparedBoard {
    board: LocalBoard;
    /** Projects root of the server: it holds nothing but a link to the workspace. */
    root: string;
    remove(): void;
}
/**
 * Prepare a projects root for a tracker that stays where it is.
 *
 * pm-web owns the folders of its projects and deletes them with the project. The workspace of a local board belongs to
 * the user, so the root contains only a link to it. The storage layer removes such a link without following it, and
 * {@link PreparedBoard.remove} deletes no folder that has content.
 *
 * @param tracker - Resolved tracker folder; it has to be `<workspace>/.agents/pm`.
 * @param author - Name for the changes made on the board.
 */
export declare function prepareLocalBoard(tracker: string, author: string): PreparedBoard;
/** Enter the account and the project of a local board into its fresh database. */
export declare function registerLocalBoard(pool: Pick<Pool, "query">, board: LocalBoard): Promise<void>;
/**
 * Turn the application into a board for one person.
 *
 * `/local/<token>` signs the browser in. Everything that manages accounts, projects, shares, extensions or GitHub links
 * is refused, because the database forgets it at the end and the workspace belongs to the user.
 */
export declare function localBoardAccess(board: LocalBoard): RequestHandler;
