import { type PreparedBoard } from "./local-board.ts";
/** The server could not take its port, usually because another program uses it. */
export declare class PortUnavailableError extends Error {
}
/** The outcome that `pm web local` reports after the board was closed. */
export interface LocalBoardOutcome {
    status: "stopped";
    port: number;
}
/**
 * Run the server for a prepared board until it is stopped, and print the address once it answers.
 *
 * @param serverPath - Built server entry.
 * @param port - Port to listen on; 0 picks a free one.
 * @param prepared - Board and projects root.
 * @param print - Receives the lines for the person at the terminal.
 */
export declare function runLocalBoard(serverPath: string, port: string, prepared: PreparedBoard, print?: (line: string) => void): Promise<LocalBoardOutcome>;
/**
 * Open a prepared board on the port that was asked for. Without one, take the usual port or, if it is busy, a free one.
 *
 * @param requested - Port from the user, if any.
 * @param usual - Port to try first otherwise.
 */
export declare function openLocalBoard(serverPath: string, requested: string | undefined, usual: string, prepared: PreparedBoard, print?: (line: string) => void): Promise<LocalBoardOutcome>;
