import { broadcastProjectEvent } from './sse.ts';
import { randomUUID } from 'node:crypto';
import { pool } from '../db.ts';
import { readAuthorizedProject, ProjectReadError } from './authorized-project-reads.ts';
import { AgentContextError, type AgentContextInput, type AgentContextPacket } from '../agent-context.ts';

/** Require bounded text and reject blank values before they enter the packet store. */
function text(value: unknown, max = 1000): value is string { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }
/** Reject ambiguous consent, malformed receipt references and oversized agent envelopes without truncation. */
export function validateAgentContext(input: unknown): AgentContextInput {
  const row = input as AgentContextInput | null;
  const issue = (entry: { reason: string; remedy: string }) => entry && text(entry.reason) && text(entry.remedy);
  const issues = (value: unknown): boolean => Array.isArray(value) && value.length <= 20 && value.every(issue);
  if (!row || (row.items !== undefined && (!Array.isArray(row.items) || row.items.length === 0 || row.items.length > 20 || new Set(row.items).size !== row.items.length || !row.items.every(id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/.test(id)))) || row.consent !== true || !text(row.agent, 160) || !text(row.question, 2000) || !Array.isArray(row.viewers) || row.viewers.length > 20 || !row.viewers.every(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) || new Set(row.viewers).size !== row.viewers.length || !issues(row.gaps) || !Array.isArray(row.receipts) || row.receipts.length > 20 || !row.receipts.every(receipt => receipt && ['core-output-session', 'pm-context-pack'].includes(receipt.source) && text(receipt.receiptId, 160) && text(receipt.revision, 160) && text(receipt.servedAt, 40) && Number.isFinite(Date.parse(receipt.servedAt)) && issues(receipt.omission)) || Buffer.byteLength(JSON.stringify(row), 'utf8') > 12288) {
    throw new AgentContextError('invalid_input', 'Supply explicit consent, an agent, question, up to 20 viewer UUIDs, source receipt references with revisions and timestamps, and bounded gaps with remedies; keep the packet below 12 KiB.', 400);
  }
  // Allowlist the stored projection so transport fields cannot overwrite authorization or revision bindings.
  return { agent: row.agent, ...(row.items === undefined ? {} : { items: [...row.items].sort() }), question: row.question, consent: true, viewers: row.viewers, receipts: row.receipts.map(receipt => ({ source: receipt.source, receiptId: receipt.receiptId, revision: receipt.revision, servedAt: receipt.servedAt, omission: receipt.omission.map(entry => ({ reason: entry.reason, remedy: entry.remedy })) })), gaps: row.gaps.map(entry => ({ reason: entry.reason, remedy: entry.remedy })) };
}

/** Refuse hidden and absent scopes identically, including revoked snapshots. */
export function hiddenContext(): never { throw hiddenContextRefusal(); }

/** Indistinguishable refusal for absent packets and unavailable project or packet access. */
export function hiddenContextRefusal(): AgentContextError {
  return new AgentContextError('not_found', 'Ask the publisher to consent to this viewer and share the current packet revision; verify project access.', 404);
}

/** Share the authoritative audience predicate across packet retrieval, discovery and impact previews. */
export function contextAudience(parameter: '$2' | '$3'): string {
  return `(publisher=ANY(${parameter}::uuid[]) OR viewers && ${parameter}::uuid[])`;
}

/** List authorized metadata only; PostgreSQL applies the audience predicate before projection. */
export async function listAgentContexts(project: string, principal: string, offset = 0): Promise<{ packets: Pick<AgentContextPacket, 'id' | 'revision' | 'agent' | 'updatedAt'>[]; nextOffset: number | null; returned: number }> {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new AgentContextError('invalid_input', 'Use the nonnegative nextOffset returned by the authorized list.', 400);
  const rows = await pool.query<{ packet: AgentContextPacket }>(`SELECT packet FROM pm_agent_context WHERE project_id=$1 AND ${contextAudience('$2')} ORDER BY updated_at DESC,id LIMIT 21 OFFSET $3`, [project, [principal], offset]);
  return { returned: Math.min(20, rows.rows.length), nextOffset: rows.rows.length > 20 ? offset + 20 : null, packets: rows.rows.slice(0, 20).map(({ packet }) => ({ id: packet.id, revision: packet.revision, agent: packet.agent, updatedAt: packet.updatedAt })) };
}

/** Use the same safe stale-revision remedy for direct reads and scoped provider admission. */
export function packetRevisionConflict(status = 409): AgentContextError {
  return new AgentContextError('revision_conflict', 'Refresh authorized packet metadata and inspect its current revision before retrieval.', status);
}

/** Retrieve only a currently consented packet in the authenticated principal's project and audience. */
export async function getAgentContext(project: string, principal: string, id: string, revision: string): Promise<AgentContextPacket> {
  const rows = await pool.query<{ packet: AgentContextPacket }>(`SELECT packet FROM pm_agent_context WHERE project_id=$1 AND id=$2 AND ${contextAudience('$3')}`, [project, id, [principal]]);
  const packet = rows.rows[0]?.packet;
  if (!packet) hiddenContext();
  if (packet.revision !== revision) throw packetRevisionConflict();
  return packet;
}

/** Resolve only the requested item IDs in the publishing editor's pinned project. */
async function resolveSelectedItems(project: string, principal: string, requested: string[]): Promise<string[]> {
  return readAuthorizedProject(principal, project, 'item-identity', async (reader, access) => {
    if (access.permission !== 'edit') throw new ProjectReadError(403);
    const items: string[] = [];
    for (const id of requested) {
      const canonical = await reader.resolveItemId(id);
      if (!canonical) throw new AgentContextError('invalid_input', 'Select only existing items from this project that can be resolved without activating extensions, then publish again.', 400);
      items.push(canonical);
    }
    return items;
  });
}

/** Publish or replace an owned snapshot using one atomic compare-and-swap; revisions bind audience and evidence. */
export async function publishAgentContext(project: string, principal: string, input: unknown, binding?: { id: string; revision: string }): Promise<AgentContextPacket> {
  const submitted = validateAgentContext(input);
  // Check the canonical envelope too, including duplicate aliases and the byte limit.
  const data = submitted.items
    ? validateAgentContext({ ...submitted, items: await resolveSelectedItems(project, principal, submitted.items) })
    : submitted;
  const packet: AgentContextPacket = { ...data, id: binding?.id ?? randomUUID(), revision: randomUUID(), publisher: principal, updatedAt: new Date().toISOString() };
  if (binding) {
    const result = await pool.query('UPDATE pm_agent_context SET viewers=$1,packet=$2,updated_at=NOW() WHERE project_id=$3 AND id=$4 AND publisher=$5 AND revision=$6 RETURNING id', [data.viewers, packet, project, binding.id, principal, binding.revision]);
    if (!result.rowCount) throw new AgentContextError('revision_conflict', 'Refresh an owned packet and submit against its current revision.', 409);
  } else {
    await pool.query('INSERT INTO pm_agent_context(id,project_id,publisher,viewers,packet) VALUES($1,$2,$3,$4,$5)', [packet.id, project, principal, data.viewers, packet]);
  }
  broadcastProjectEvent(project, { type: 'agent-context-changed', data: {} });
  return packet;
}

/** Delete an owned snapshot with revision fencing; removed audiences cannot retrieve or discover it again. */
export async function revokeAgentContext(project: string, principal: string, id: string, revision: string): Promise<{ revoked: true }> {
  const result = await pool.query('DELETE FROM pm_agent_context WHERE project_id=$1 AND id=$2 AND publisher=$3 AND revision=$4 RETURNING id', [project, id, principal, revision]);
  if (!result.rowCount) throw new AgentContextError('revision_conflict', 'Refresh an owned packet and revoke its current revision.', 409);
  broadcastProjectEvent(project, { type: 'agent-context-changed', data: {} });
  return { revoked: true };
}
