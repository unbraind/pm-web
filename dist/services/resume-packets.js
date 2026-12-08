import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { assertInitializedTracker, getSettingsPath } from '@unbrained/pm-cli/sdk';
import { existsSync, statSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { ProjectHistoryLimitError, ProjectHistoryMalformedError, readDirectoryHistory } from './project-history.js';
import { PROJECT_READ_POLICIES } from './project-read-policy.js';
import { AgentContextError } from '../agent-context.js';
const fallbackKey = randomBytes(32);
/** Use the deployment's shared session secret so cursors survive replicas and restarts; rotation requires reorientation. */
function key() { return process.env.JWT_SECRET ? createHash('sha256').update(`pm-web-resume/v1:${process.env.JWT_SECRET}`).digest() : fallbackKey; }
/** Hash exact SDK values without implementing native-field normalization. */
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
/** Use the same reorientation remedy for cursor, binding and storage conflicts. */
export function resumeReorientation() {
    return new AgentContextError('reorientation_required', 'Reorient with the current authorized question and selected items, then admit a fresh baseline without a cursor.', 409);
}
/** A cursor that cannot prove the admitted prefix never advances. */
function reorient() { throw resumeReorientation(); }
/** Encrypt only frontier metadata, never a pending change or context snapshot. */
function seal(state) {
    const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(), nonce);
    cipher.setAAD(Buffer.from('pm-web-resume/v1'));
    const body = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
}
/** Authenticate opaque metadata before using any count, hash or identity supplied by a caller. */
function open(token) {
    try {
        if (!/^[A-Za-z0-9_-]{40,8192}$/.test(token))
            return reorient();
        const bytes = Buffer.from(token, 'base64url'), decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from('pm-web-resume/v1'));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const state = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
        if (state.protocol !== 1 || !Array.isArray(state.streams) || state.streams.length > 20 || !state.streams.every(row => Number.isSafeInteger(row.count) && row.count >= 0 && typeof row.hash === 'string'))
            return reorient();
        return state;
    }
    catch {
        return reorient();
    }
}
/** Pass the shared remaining allowance to each authoritative stream, before it reads. */
async function streams(source, items, step, authorize) {
    const result = new Map();
    let count = 0;
    let bytes = 0;
    for (const item of items) {
        await step('before-authoritative-read');
        await authorize();
        const policy = PROJECT_READ_POLICIES.resume;
        const snapshot = await source.history(item, { events: policy.maxEvents - count, bytes: policy.maxBytes - bytes }).catch((error) => {
            if (error instanceof ProjectHistoryMalformedError)
                throw new AgentContextError(error.code, error.remedy, 503);
            if (error instanceof ProjectHistoryLimitError)
                throw resumeLimitRefusal();
            throw error;
        });
        await step('after-authoritative-read');
        count += snapshot.entries.length;
        bytes += snapshot.bytes;
        if (count > policy.maxEvents || bytes > policy.maxBytes)
            throw resumeLimitRefusal();
        result.set(item, snapshot.entries.map((entry, i) => ({
            item_id: item, version: i + 1, entry,
        })));
    }
    return result;
}
/** Report an unchanged cursor and safe recovery for any provider budget refusal. */
function resumeLimitRefusal() {
    return new AgentContextError('unavailable', 'Narrow the publisher-selected items to fit the retained history limits, then retry.', 503);
}
/** Bind a prefix to physical versions and every native history field, including relationships and exact whitespace. */
function prefix(item, rows, count) {
    return { item, count, hash: digest(rows.slice(0, count).map(row => [row.version, row.entry])) };
}
/** Emit bounded field references rather than raw patches, messages or private source contents. */
function change(row) {
    const fields = [...new Set((row.entry.patch ?? []).map(patch => patch.path))].sort();
    return { key: digest([row.item_id, row.version, row.entry]), item: row.item_id, version: row.version, operation: row.entry.op, fields: fields.slice(0, 20).map(field => field.slice(0, 160)), omittedFields: Math.max(0, fields.length - 20) + fields.slice(0, 20).filter(field => field.length > 160).length };
}
/** Stabilize the byte receipt including the receipt's own digits. */
function measure(packet) {
    for (let i = 0; i < 4; i++)
        packet.budget.bytes = Buffer.byteLength(JSON.stringify(packet));
    return packet.budget.bytes;
}
/**
 * Admit or resume an authorized question. Callers recheck live authorization at both boundaries.
 * The optional observer is a deterministic scheduling seam; it never replaces SDK storage or authorization.
 * Only returned rows advance the encrypted frontier. Replaying an old cursor returns stable event keys,
 * while advancing the accepted cursor delivers each immutable event once, including backdated appends.
 */
export async function buildResumePacketFromHistory(history, binding, options, authorize, step = async () => { }) {
    await step('before-authorization');
    const scope = await authorize();
    await step('after-authorization');
    if (scope.id !== binding.id || scope.revision !== binding.revision)
        return reorient();
    const items = scope.items;
    if (!items?.length)
        throw new AgentContextError('reorientation_required', 'Ask the publisher to select question-relevant items in the consented context packet, then reorient and admit a baseline.', 409);
    const budget = options.budget ?? 12288;
    if (!Number.isSafeInteger(budget) || budget < 2048 || budget > 16384)
        throw new AgentContextError('invalid_input', 'Supply a UTF-8 JSON budget from 2048 to 16384 bytes.', 400);
    const identity = digest([history.scope, binding, items, scope.question]);
    const previous = options.cursor === undefined ? undefined : open(options.cursor);
    if (previous && (previous.binding !== identity || previous.streams.length !== items.length || previous.streams.some((row, i) => row.item !== items[i])))
        return reorient();
    const source = await streams(history, items, step, authorize);
    const frontier = items.map((item, i) => {
        const rows = source.get(item);
        if (!rows.length && !previous)
            return reorient();
        const old = previous?.streams[i];
        if (old && (old.count > rows.length || prefix(item, rows, old.count).hash !== old.hash))
            return reorient();
        return prefix(item, rows, old?.count ?? rows.length);
    });
    const pending = previous ? items.flatMap((item, i) => source.get(item).slice(frontier[i].count)) : [];
    const packet = { protocol: 'pm-web-resume/v1', phase: previous ? 'delta' : 'admitted', revision: binding.revision, cursor: '', changes: [], receipt: { complete: true, missed: pending.length, returned: 0, deferred: pending.length, baselineEvents: frontier.reduce((sum, row) => sum + row.count, 0), source: 'sdk-history', remedy: '' }, budget: { bytes: 0, ceiling: budget } };
    /** Refresh opaque metadata and completeness after each whole-row admission. */
    const update = () => {
        packet.cursor = seal({ protocol: 1, binding: identity, streams: frontier });
        packet.receipt.returned = packet.changes.length;
        packet.receipt.deferred = pending.length - packet.changes.length;
        packet.receipt.complete = packet.receipt.deferred === 0;
        packet.receipt.remedy = packet.receipt.complete ? 'Persist the accepted cursor; fetch native items through the authorized project SDK for full state.' : 'Resume with this cursor for deferred changes; no deferred row has been admitted.';
        measure(packet);
    };
    update();
    for (const row of pending.slice(0, 50)) {
        const index = items.indexOf(row.item_id), before = frontier[index];
        frontier[index] = prefix(row.item_id, source.get(row.item_id), row.version);
        packet.changes.push(change(row));
        update();
        if (packet.budget.bytes > budget) {
            packet.changes.pop();
            frontier[index] = before;
            update();
            break;
        }
    }
    if (packet.budget.bytes > budget || (pending.length > 0 && packet.changes.length === 0))
        throw new AgentContextError('budget_too_small', 'Increase the packet budget to fit the cursor, receipts and at least one whole change; no cursor advanced.', 409);
    await step('before-final-authorization');
    const current = await authorize();
    if (current.revision !== scope.revision || current.id !== scope.id)
        return reorient();
    // Authorization above is the read's linearization point; no asynchronous work follows it.
    return packet;
}
/** Compatibility entry point for a caller that already authorizes access to one explicit tracker. */
export async function buildResumePacket(pmRoot, binding, options, authorize, step) {
    const scope = await authorize();
    if (scope.id !== binding.id || scope.revision !== binding.revision)
        return reorient();
    // Explicit-root callers need not use the canonical directory name.
    const source = await bindExplicitResumeRoot(pmRoot);
    const result = await buildResumePacketFromHistory(source, binding, options, authorize, step);
    await source.assertCurrent();
    const current = await authorize();
    if (current.id !== binding.id || current.revision !== binding.revision)
        return reorient();
    source.assertIdentity();
    return result;
}
/** Preserve the SDK's explicit-directory entry point without rediscovering a caller's workspace from cwd. */
async function bindExplicitResumeRoot(root) {
    await assertInitializedTracker(root);
    /** Revalidation checks only physical directory identity. The SDK owns all tracker contents. */
    async function identity() {
        const tracker = await realpath(root);
        const { dev, ino } = await stat(tracker, { bigint: true });
        return { tracker, device: dev.toString(), inode: ino.toString() };
    }
    const admitted = await identity();
    const scope = digest(['sdk-directory/v1', admitted]);
    /** Detect a replaced tracker before reading or releasing a resume result. */
    async function assertCurrent() {
        const current = await identity().catch(() => undefined);
        if (!current || digest(['sdk-directory/v1', current]) !== scope)
            return reorient();
        await assertInitializedTracker(admitted.tracker);
    }
    return {
        scope,
        assertCurrent,
        /** Recheck only directory metadata after the caller's final authorization await. */
        assertIdentity() {
            try {
                const current = statSync(root, { bigint: true });
                if (current.isDirectory() && current.dev.toString() === admitted.device && current.ino.toString() === admitted.inode
                    && existsSync(getSettingsPath(root)))
                    return;
            }
            catch {
                // A vanished or unreadable directory no longer matches the admitted scope.
            }
            return reorient();
        },
        async history(item, budget) {
            await assertCurrent();
            return readDirectoryHistory(admitted.tracker, item, false, budget);
        },
    };
}
//# sourceMappingURL=resume-packets.js.map