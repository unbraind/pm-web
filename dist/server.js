import "./server-preflight.js";
import { logEvent, logError } from "./observability.js";
import { realtimeHealth } from "./services/realtime-observability.js";
import { initSchema, pool } from "./db.js";
import { createApp, readPackageVersion } from "./app.js";
import { localBoard, registerLocalBoard } from "./local-board.js";
import { projectsRoot } from "./services/pm-runner.js";
import { cleanupStaleClients, closeAllSSEClients, deliverProjectEvent } from "./services/sse.js";
import { startRealtimeBus } from "./services/realtime-bus.js";
import { startProjectWatcher } from "./services/project-watcher.js";
import { startMutationEventWatcher } from "./services/mutation-event-watcher.js";
/** Preserve fatal semantics while emitting privacy-safe structured diagnostics. */
function fatalError(error) {
    logError("unhandled_error", error);
    // A piped stdout write may still be queued. Exit only after earlier writes finish.
    process.stdout.write("", () => process.exit(1));
}
process.once("uncaughtException", fatalError);
process.once("unhandledRejection", fatalError);
const PORT = parseInt(process.env.PORT || "4000", 10);
// Wire the real `/healthz` probing handler with the production dependencies:
// the shared PostgreSQL pool (probed with `SELECT 1`) and the host-mounted
// projects root (probed for writability). Supplying these here is what makes
// the deployed service report 503 during a Postgres or projects-volume outage
// instead of the unconditional `ok:true` the route used to return.
const board = localBoard();
const app = createApp({
    localBoard: board,
    health: {
        pool,
        realtime: realtimeHealth,
        projectsRoot: projectsRoot(),
        version: readPackageVersion(),
    },
});
// Init DB schema, then start server
initSchema()
    .then(async () => {
    if (board)
        await registerLocalBoard(pool, board);
    /** Background project sources enter the same ownership scope as request-driven fanout. */
    const emit = (projectId, event) => {
        app.withProjectWork(() => deliverProjectEvent(projectId, event));
    };
    const closeRealtimeBus = await startRealtimeBus(pool, emit);
    const stopProjectWatcher = startProjectWatcher({ emit });
    const stopMutationEventWatcher = startMutationEventWatcher({ emit });
    // Express 5 invokes the listen callback WITH the error (it is installed
    // as the server's 'error' handler), so ignoring the argument turns
    // EADDRINUSE into a false "running" message and a process that idles
    // forever without owning the port.
    let bindFailed = false;
    const listening = (err) => {
        if (err) {
            bindFailed = true;
            logError("bind_error", err);
            if (!process.send)
                process.exit(1);
            process.send({ type: "pm-web-bind-error" }, () => process.exit(1));
            return;
        }
        const address = server.address();
        if (process.send && typeof address === "object" && address)
            process.send({ type: "pm-web-listening", port: address.port });
        logEvent("server_started", { port: typeof address === "object" && address ? address.port : PORT });
    };
    const server = board ? app.listen(PORT, "127.0.0.1", listening) : app.listen(PORT, listening);
    server.on("error", (err) => {
        // The listen callback got the same error and is still telling the parent process about it.
        if (bindFailed)
            return;
        logError("server_error", err);
        process.exit(1);
    });
    // Periodic cleanup of stale SSE clients
    const staleClientTimer = setInterval(cleanupStaleClients, 5 * 60 * 1000);
    server.on("close", () => {
        clearInterval(staleClientTimer);
        void closeRealtimeBus()
            .finally(() => pool.end())
            .finally(() => process.exit(0));
    });
    let shuttingDown = false;
    /** End streaming responses and settle project work before closing the listener. */
    const shutdown = () => {
        if (shuttingDown)
            return;
        shuttingDown = true;
        closeAllSSEClients();
        stopProjectWatcher();
        void app.settleProjectWork(stopMutationEventWatcher).then(() => { server.close(); }, fatalError);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    if (board) {
        // The command that started the board asks it to stop. If that command is gone, nobody else would.
        process.on("message", (message) => { if (message.type === "pm-web-stop")
            shutdown(); });
        process.once("disconnect", shutdown);
    }
})
    .catch((err) => {
    process.stderr.write("PostgreSQL initialization failed. Check DATABASE_URL or POSTGRES_* settings, database reachability and CREATE/ALTER permissions. Connection details redacted.\n");
    logError("initialization_error", err);
    process.exit(1);
});
//# sourceMappingURL=server.js.map