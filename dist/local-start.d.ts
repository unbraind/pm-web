import { type PreparedBoard } from "./local-board.ts";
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
