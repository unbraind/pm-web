import { createHash, randomUUID } from 'node:crypto';
import { acquireLock, listAllComplete, isPmCliExpectedError, EXIT_CODE, type PlanCommandResult, type PmCompleteListResult } from '@unbrained/pm-cli/sdk';
import { ProjectInventoryPreflightError, ProjectReadError } from './project-read-error.ts';
import { getPmClient } from './pm-runner.ts';

/** Explicit alternatives and evidence attached to a core Plan decision log entry. */
export interface DecisionRequestInput {
  planId: string;
  question: string;
  alternatives: string[];
  evidence: string;
}

/**
 * Authenticated capability supplied by the embedding application; local CLI users own their tracker.
 * `configured` says that nobody named the author and it is the default of the project.
 */
export interface DecisionActor { author: string; permission: 'edit' | 'view'; configured?: boolean }

/** Leave a project default to pm, which then records it as configured and not as stated by somebody. */
function statedAuthor(actor: DecisionActor): string | undefined { return actor.configured ? undefined : actor.author; }

/** Compact request projection; acknowledgments leave status pending. */
export interface DecisionRequest extends DecisionRequestInput {
  id: string;
  author: string;
  createdAt: string;
  revision: string;
  status: 'pending' | 'answered';
  acknowledgments: number;
}

/** Revision-bound response; approval records a choice and never executes code or closes work. */
export interface DecisionResponseInput {
  planId: string;
  requestId: string;
  revision: string;
  action: 'approve' | 'acknowledge';
  alternative?: number;
  reason: string;
}

/** Bounded agent result with explicit continuation and separate completion semantics. */
export interface DecisionInboxPage {
  requests: DecisionRequest[];
  total: number;
  nextOffset: number | null;
  codeReview: false;
  taskCompletion: false;
}

/** Owned immutable projection of one complete SDK corpus, before any presentation pagination. */
export type DecisionInboxSnapshot = readonly (Omit<Readonly<DecisionRequest>, 'alternatives'> & { readonly alternatives: readonly string[] })[];

/** Stable refusals with a concrete next action for human and agent clients. */
export class DecisionInboxError extends Error {
  /** Stable refusal category shared by transport consumers. */
  readonly code: 'invalid_input' | 'invalid_record' | 'view_only' | 'not_found' | 'revision_conflict' | 'already_answered' | 'unavailable';
  /** Safe next action for the caller, without provider exception details. */
  readonly remedy: string;
  /** HTTP status used by the route adapter. */
  readonly status: number;
  /** Optional server-only reason when a repeated inventory check refuses the corpus. */
  readonly preflightReason?: ProjectInventoryPreflightError['code'];
  /** Build a transport-neutral refusal without exposing storage details. */
  constructor(code: DecisionInboxError['code'], remedy: string, status: number, preflightReason?: ProjectInventoryPreflightError['code']) {
    super(code.replaceAll('_', ' '));
    this.name = 'DecisionInboxError';
    this.code = code; this.remedy = remedy; this.status = status; this.preflightReason = preflightReason;
  }
}

interface RequestRecord { kind: 'request'; id: string; question: string; alternatives: string[] }
interface ResponseRecord { kind: 'approve' | 'acknowledge'; id: string; revision: string; reason: string; alternative?: number }
type InboxRecord = RequestRecord | ResponseRecord;
const PREFIX = 'pm-web:decision-inbox:v1:';

/** Require bounded nonempty strings before storing or interpreting an inbox record. */
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

/** Refuse malformed transport input with the same typed contract on every surface. */
function invalid(): never {
  throw new DecisionInboxError('invalid_input', 'Supply a plan id, bounded text, 2–8 distinct alternatives and evidence; responses need the current revision, action, reason and a zero-based choice for approval.', 400);
}

/** Preserve absent pagination defaults while refusing blank or structured transport values. */
export function decisionInboxNumber(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  if (typeof raw === 'number') return raw;
  return typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
}

/** Decode only explicit versioned entries; unrelated core decisions remain outside this workflow. */
function decode(rationale: string | undefined): InboxRecord | undefined {
  if (!rationale?.startsWith(PREFIX)) return;
  let row: unknown;
  try { row = JSON.parse(rationale.slice(PREFIX.length)); } catch { invalid(); }
  if (!row || typeof row !== 'object') invalid();
  const data = row as Record<string, unknown>;
  if (!text(data.id, 80)) invalid();
  if (data.kind === 'request') {
    if (!text(data.question, 1000) || !Array.isArray(data.alternatives) || data.alternatives.length < 2 || data.alternatives.length > 8 || !data.alternatives.every(value => text(value, 240)) || new Set(data.alternatives).size !== data.alternatives.length) invalid();
    return { kind: 'request', id: data.id, question: data.question, alternatives: data.alternatives as string[] };
  }
  if ((data.kind !== 'approve' && data.kind !== 'acknowledge') || !text(data.revision, 64) || !text(data.reason, 2000) || (data.kind === 'approve' && (!Number.isInteger(data.alternative) || Number(data.alternative) < 0 || Number(data.alternative) > 7))) invalid();
  return { kind: data.kind, id: data.id, revision: data.revision, reason: data.reason, ...(data.kind === 'approve' ? { alternative: Number(data.alternative) } : {}) };
}

/** Project the existing core log without inventing an item type or changing plan lifecycle. */
function project(plan: Pick<PlanCommandResult['plan'], 'id' | 'decisions'>): DecisionRequest[] {
  try { return projectRecords(plan); }
  catch (error) {
    if (!(error instanceof DecisionInboxError) || error.code !== 'invalid_input') throw error;
    throw new DecisionInboxError('invalid_record', `Inspect Plan ${plan.id} with pm plan show and repair malformed or duplicate decision-inbox records before retrying.`, 503);
  }
}

/** Validate the stored envelopes as one log so ambiguous requests cannot receive responses. */
function projectRecords(plan: Pick<PlanCommandResult['plan'], 'id' | 'decisions'>): DecisionRequest[] {
  const decisions = plan.decisions ?? [];
  const records = decisions.map(entry => ({ entry, record: decode(entry.rationale) }));
  const responsesById = new Map<string, typeof records>();
  for (const row of records) {
    if (!row.record || row.record.kind === 'request') continue;
    const group = responsesById.get(row.record.id) ?? [];
    group.push(row); responsesById.set(row.record.id, group);
  }
  const requestIds = new Set<string>();
  return records.flatMap(({ entry, record }) => {
    if (record?.kind !== 'request') return [];
    if (!text(entry.evidence, 2000) || !text(entry.author, 160)) invalid();
    if (requestIds.has(record.id)) invalid();
    requestIds.add(record.id);
    const responses = responsesById.get(record.id) ?? [];
    const request: DecisionRequest = { planId: plan.id, id: record.id, question: record.question, alternatives: record.alternatives, evidence: entry.evidence ?? '', author: entry.author, createdAt: entry.ts,
      revision: createHash('sha256').update(JSON.stringify([entry, ...responses.map(row => row.entry)])).digest('hex'),
      status: responses.some(row => row.record?.kind === 'approve') ? 'answered' as const : 'pending' as const,
      acknowledgments: responses.filter(row => row.record?.kind === 'acknowledge').length };
    if (Buffer.byteLength(JSON.stringify(request), 'utf8') + 1 > 16000) invalid();
    return [request];
  });
}

/** Require edit capability before any lock, tracker read, or SDK mutation. */
function editor(actor: DecisionActor): void {
  if (actor.permission !== 'edit') throw new DecisionInboxError('view_only', 'Ask a project editor to respond or request edit access.', 403);
  if (!text(actor.author, 160)) invalid();
}

/** Read one plan through the existing cached SDK loader. */
async function readPlan(pmRoot: string, id: string): Promise<PlanCommandResult> {
  if (!text(id, 160)) invalid();
  try { return await (await getPmClient(pmRoot)).planShow(id, { depth: 'deep' }); }
  catch (error) {
    if (isPmCliExpectedError(error) && error.exitCode === EXIT_CODE.NOT_FOUND) throw new DecisionInboxError('not_found', 'Refresh the inbox and select an existing Plan.', 404);
    if (isPmCliExpectedError(error) && error.exitCode === EXIT_CODE.USAGE) throw new DecisionInboxError('invalid_input', 'Select an existing Plan; other item types cannot hold plan decision requests.', 400);
    throw new DecisionInboxError('unavailable', 'Inspect the Plan with pm plan show and verify tracker availability before retrying.', 503);
  }
}

/** Capture pending requests once through the SDK; aggregates must consume this instead of refreshing offset pages. */
export async function readDecisionInboxSnapshot(pmRoot: string): Promise<DecisionInboxSnapshot> {
  return await decisionInboxSnapshot(() => listAllComplete({}, { pmRoot, noExtensions: true }));
}

/** Project pending records from the caller's certified, scope-bound SDK capability. */
async function decisionInboxSnapshot(read: () => Promise<PmCompleteListResult>): Promise<DecisionInboxSnapshot> {
  const corpus = await read().catch((error: unknown) => {
    if (error instanceof ProjectReadError) throw error;
    throw new DecisionInboxError('unavailable', 'Inspect tracker health and availability before refreshing the inbox.', 503,
      error instanceof ProjectInventoryPreflightError ? error.code : undefined);
  });
  const requests = corpus.items.filter(item => item.type === 'Plan').flatMap(item => project({ id: item.id, decisions: item.plan_decisions ?? [] }))
    .filter(request => request.status === 'pending').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return Object.freeze(requests.map(request => Object.freeze({ ...request, alternatives: Object.freeze([...request.alternatives]) })));
}

/** Render a bounded live page from one captured corpus without changing the aggregate source. */
export async function listDecisionInbox(pmRoot: string, options: { limit?: number; offset?: number } = {}): Promise<DecisionInboxPage> {
  return listDecisionInboxFrom(() => listAllComplete({}, { pmRoot, noExtensions: true }), options);
}

/** Render a pending page without taking a directory path from the browser route. */
export async function listDecisionInboxFrom(read: () => Promise<PmCompleteListResult>, options: { limit?: number; offset?: number } = {}): Promise<DecisionInboxPage> {
  const limit = options.limit ?? 20, offset = options.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Number.isSafeInteger(offset) || offset < 0) invalid();
  const requests = await decisionInboxSnapshot(read);
  const page: DecisionRequest[] = [];
  let bytes = 256;
  for (const request of requests.slice(offset, offset + limit)) {
    const size = Buffer.byteLength(JSON.stringify(request), 'utf8') + 1;
    if (bytes + size > 16384) break;
    page.push({ ...request, alternatives: [...request.alternatives] }); bytes += size;
  }
  const end = offset + page.length;
  return { requests: page, total: requests.length, nextOffset: end < requests.length ? end : null, codeReview: false, taskCompletion: false };
}

/** Append a request through the audited core plan decision mutation; no schema or lifecycle change. */
export async function requestDecision(pmRoot: string, actor: DecisionActor, input: DecisionRequestInput): Promise<DecisionRequest> {
  editor(actor);
  if (!input || !text(input.question, 1000) || !text(input.evidence, 2000) || !Array.isArray(input.alternatives)) invalid();
  const record: RequestRecord = { kind: 'request', id: randomUUID(), question: input.question.trim(), alternatives: input.alternatives.map(value => typeof value === 'string' ? value.trim() : value) };
  decode(PREFIX + JSON.stringify(record));
  if (Buffer.byteLength(JSON.stringify([record, input.evidence, actor.author, input.planId]), 'utf8') > 14000) invalid();
  project((await readPlan(pmRoot, input.planId)).plan);
  await (await getPmClient(pmRoot)).planDecision(input.planId, { decisionText: record.question, decisionRationale: PREFIX + JSON.stringify(record), decisionEvidence: input.evidence.trim(), author: statedAuthor(actor), message: 'Request a human-agent decision' });
  return project((await readPlan(pmRoot, input.planId)).plan).find(request => request.id === record.id)!;
}

/** Serialize cross-process responses with a public SDK lock and check revisions inside it before audited append. */
export async function respondToDecision(pmRoot: string, actor: DecisionActor, input: DecisionResponseInput): Promise<{ request: DecisionRequest; codeReview: false; taskCompletion: false }> {
  editor(actor);
  if (!input || !text(input.planId, 160) || !text(input.requestId, 80) || !text(input.revision, 64) || !text(input.reason, 2000) || !['approve', 'acknowledge'].includes(input.action)) invalid();
  const planId = (await readPlan(pmRoot, input.planId)).plan.id;
  const key = createHash('sha256').update(JSON.stringify([planId, input.requestId])).digest('hex');
  const release = await acquireLock(pmRoot, `web-inbox-${key}`, 120, actor.author, false, true, 5000);
  try {
    const request = project((await readPlan(pmRoot, planId)).plan).find(row => row.id === input.requestId);
    if (!request) throw new DecisionInboxError('not_found', 'Refresh the inbox and select an existing request.', 404);
    if (request.revision !== input.revision) throw new DecisionInboxError('revision_conflict', 'Refresh the inbox, inspect the latest evidence and submit against its new revision.', 409);
    if (request.status === 'answered') throw new DecisionInboxError('already_answered', 'Create a new request if the decision needs reconsideration.', 409);
    if (input.action === 'approve' && (!Number.isInteger(input.alternative) || Number(input.alternative) < 0 || Number(input.alternative) >= request.alternatives.length)) invalid();
    const record: ResponseRecord = { kind: input.action, id: input.requestId, revision: input.revision, reason: input.reason.trim(), ...(input.action === 'approve' ? { alternative: input.alternative } : {}) };
    await (await getPmClient(pmRoot)).planDecision(planId, { decisionText: input.action === 'approve' ? `Approved: ${request.alternatives[input.alternative!]}` : `Acknowledged: ${request.question}`, decisionRationale: PREFIX + JSON.stringify(record), author: statedAuthor(actor), message: 'Respond to a human-agent decision; no review or completion' });
    return { request: project((await readPlan(pmRoot, planId)).plan).find(row => row.id === input.requestId)!, codeReview: false, taskCompletion: false };
  } finally { await release().catch(() => undefined); }
}
