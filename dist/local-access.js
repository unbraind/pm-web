import { timingSafeEqual } from "node:crypto";
import { setSessionCookie } from "./auth.js";
import { LOCAL_COOKIE } from "./local-board.js";
import { isUnsafeMethod } from "./rate-limit.js";
/** Cookies of other boards that never bother anybody. */
const FEW_COOKIES = 10;
/** Age in seconds from which a board counts as gone once there are more. */
const OLD_COOKIE = 24 * 60 * 60;
/** Read when a session was issued. The signature belongs to another board and does not matter here. */
function issuedAt(session) {
    try {
        return Number(JSON.parse(Buffer.from(session.split(".")[1] ?? "", "base64url").toString("utf8")).iat) || 0;
    }
    catch {
        return 0;
    }
}
/**
 * Names of the cookies to delete at a sign-in. Each start of a board leaves one until the browser closes, and dozens of
 * them would make every request too large. Cookies ignore the port, so nobody can tell which boards still run: only old
 * ones go, and only when there are many.
 */
function outdatedCookies(header, own) {
    const others = header.split(/;\s*/).map((pair) => { const [name, session] = pair.split("="); return { name: name, session: session ?? "" }; })
        .filter(({ name }) => name.startsWith(LOCAL_COOKIE) && name !== own);
    const limit = Date.now() / 1000 - OLD_COOKIE;
    return others.length > FEW_COOKIES ? others.filter(({ session }) => issuedAt(session) < limit).map(({ name }) => name) : [];
}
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
            for (const name of outdatedCookies(req.headers.cookie ?? "", board.cookie))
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