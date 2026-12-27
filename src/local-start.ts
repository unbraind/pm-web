import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import { LOCAL_BOARD_VARIABLE, type PreparedBoard } from "./local-board.ts";
import { redactStartupLog } from "./startup-config.ts";

/** Settings of a regular server that must not reach a local board, whatever the user's shell exports. */
const SERVER_SETTINGS = /^(DATABASE_URL|POSTGRES_|OIDC_|NEO4J_|PM_WEB_|NODE_ENV$|PM_PATH$|PM_GLOBAL_PATH$)/;

/** The server could not take its port, usually because another program uses it. */
export class PortUnavailableError extends Error {}

/** The outcome that `pm web local` reports after the board was closed. */
export interface LocalBoardOutcome { status: "stopped"; port: number; }

/**
 * Run the server for a prepared board until it is stopped, and print the address once it answers.
 *
 * @param serverPath - Built server entry.
 * @param port - Port to listen on; 0 picks a free one.
 * @param prepared - Board and projects root.
 * @param print - Receives the lines for the person at the terminal.
 */
export async function runLocalBoard(serverPath: string, port: string, prepared: PreparedBoard, print: (line: string) => void = console.error): Promise<LocalBoardOutcome> {
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !SERVER_SETTINGS.test(name))),
    [LOCAL_BOARD_VARIABLE]: JSON.stringify(prepared.board),
    JWT_SECRET: randomBytes(32).toString("base64url"), PORT: port, PROJECTS_ROOT: prepared.root,
    // The person at the browser makes the changes, not the agent or shell that started the board.
    PM_AUTHOR: prepared.board.displayName,
    // The notice explains the cookies of a website. This page never leaves the computer.
    PM_WEB_STORAGE_NOTICE: "off",
  };
  // In the package folder the server finds the pm CLI that it was built for. On Windows it could not start a global one.
  const child = spawn(process.execPath, [serverPath], { env, cwd: path.dirname(path.dirname(serverPath)), stdio: ["ignore", "pipe", "pipe", "ipc"] });
  // The server writes a structured log. Keep its end for a failure and show nothing of it otherwise.
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => { log = (log + chunk.toString("utf8")).slice(-4000); });
  let actualPort = Number(port);
  let portTaken = false;
  child.on("message", (message: { type?: string; port?: number }) => {
    if (message.type === "pm-web-bind-error") portTaken = true;
    if (message.type !== "pm-web-listening" || message.port === undefined) return;
    actualPort = message.port;
    print(`Board for ${prepared.board.projectName}: http://127.0.0.1:${actualPort}/local/${prepared.board.token}`);
    print("Only this computer can open it. Press Ctrl+C to stop.");
  });
  // Ask instead of sending a signal: Windows would end the server in the middle of a write. Stay until it has finished.
  const forward = (): void => { if (child.connected) child.send({ type: "pm-web-stop" }); };
  process.on("SIGINT", forward).on("SIGTERM", forward);
  try {
    // A failed launch rejects, because `once` listens for the error event too.
    // "close" comes after the last message and the last line of the log.
    const [code, signal] = await once(child, "close") as [number | null, NodeJS.Signals | null];
    if (portTaken) throw new PortUnavailableError(`Port ${port} is not available. Choose another one with --port; --port 0 picks a free one.`);
    if (code !== 0 && signal !== "SIGINT" && signal !== "SIGTERM") {
      throw new Error(`The board stopped with ${code === null ? `signal ${String(signal)}` : `exit code ${code}`}.\n${redactStartupLog(log, env).trim()}`);
    }
  } finally { process.off("SIGINT", forward).off("SIGTERM", forward); }
  return { status: "stopped", port: actualPort };
}

/**
 * Open a prepared board on the port that was asked for. Without one, take the usual port or, if it is busy, a free one.
 *
 * @param requested - Port from the user, if any.
 * @param usual - Port to try first otherwise.
 */
export async function openLocalBoard(serverPath: string, requested: string | undefined, usual: string, prepared: PreparedBoard, print?: (line: string) => void): Promise<LocalBoardOutcome> {
  if (requested !== undefined) return runLocalBoard(serverPath, requested, prepared, print);
  try { return await runLocalBoard(serverPath, usual, prepared, print); }
  catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return runLocalBoard(serverPath, "0", prepared, print);
  }
}
