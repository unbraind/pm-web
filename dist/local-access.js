import { timingSafeEqual } from "node:crypto";
import { setSessionCookie } from "./auth.js";
import { LOCAL_COOKIE } from "./local-board.js";
import { isUnsafeMethod } from "./rate-limit.js";
/** Boards that can stay signed in next to a new one; with more cookies than that, most belong to boards that are gone. */
const OTHER_BOARDS = 10;
/** Whether a request names this computer, so that a foreign website cannot reach the board through its own domain name. */
function namesThisComputer(req) {
    return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? "");
}
/** Writing requests that a local board accepts: work on the tracker and signing out. Graph services and agent context need a server. Express ignores the case of a path, so this does too. */
const LOCAL_WRITES = /^\/api\/(projects\/[^/]+\/pm\/(?!upgrade\b|graph\/(provision|sync)\b|agent-context\b)|auth\/logout$)/i;
/**
 * Turn the application into a board for one person.
 *
 * `/local/<token>` signs the browser in. Everything that manages accounts, projects, shares, extensions or GitHub links
 * is refused, because the database forgets it at the end and the workspace belongs to the user.
 */
export function localBoardAccess(board) {
    const expected = Buffer.from(board.token);
    return (req, res, next) => {
        if (!namesThisComputer(req)) {
            res.status(403).json({ error: "This board answers only on this computer." });
            return;
        }
        // Without its service worker the page queues no edits. The database forgets at the end which edits it has already
        // made, so a queued one could be made twice, or reach another tracker at the same address.
        if (/^\/sw\.js$/i.test(req.path)) {
            res.status(404).end();
            return;
        }
        const token = /^\/local\/([\w-]+)$/.exec(req.path)?.[1];
        if (token !== undefined) {
            const given = Buffer.from(token);
            if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
                res.status(403).type("text/plain").send("This address is not valid any more. Use the one that pm web local printed last.\n");
                return;
            }
            // Each start leaves a cookie until the browser closes. Many of them would make every request too large.
            const others = (req.headers.cookie ?? "").split(/;\s*/).map((pair) => pair.split("=")[0]).filter((name) => name.startsWith(LOCAL_COOKIE) && name !== board.cookie);
            if (others.length > OTHER_BOARDS)
                for (const name of others)
                    res.clearCookie(name);
            setSessionCookie(res, { userId: board.userId, email: board.email });
            res.setHeader("Referrer-Policy", "no-referrer");
            res.redirect(303, "/items");
            return;
        }
        if (isUnsafeMethod(req.method) && !LOCAL_WRITES.test(req.path)) {
            res.status(403).json({ error: "Not available on a local board. It shows one tracker; accounts, projects, shares, extensions and GitHub links need a pm-web server." });
            return;
        }
        next();
    };
}
//# sourceMappingURL=local-access.js.map