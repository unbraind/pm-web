import { readAuthorizedProject } from '../services/authorized-project-reads.ts';
import { projectAccessFailure } from '../services/project-read-error.ts';
import { buildResumePacketFromHistory } from '../services/resume-packets.ts';
import type { Router, Response } from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import { verifyProjectAccess } from './projects.ts';
import { registerProjectRead } from './project-read-routes.ts';
import { routeParam } from './route-params.ts';
import { AgentContextError } from '../agent-context.ts';
import { getAgentContext, hiddenContext, listAgentContexts, packetRevisionConflict, publishAgentContext, revokeAgentContext } from '../services/agent-context.ts';

/** Validate opaque UUID bindings before PostgreSQL can produce a storage diagnostic. */
function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new AgentContextError('invalid_input', 'Supply the packet id and exact revision from the authorized packet list.', 400);
  return value;
}

/** Keep the packet protocol remedies while sharing scoped HTTP status classification. */
function contextRefusal(error: unknown): AgentContextError {
  if (error instanceof AgentContextError) return error;
  const access = projectAccessFailure(error);
  if (!access) return new AgentContextError('unavailable', 'Check project storage availability and retry.', 503);
  if (access.reason === 'packet_revision') return packetRevisionConflict(access.status);
  if (access.status === 404) return new AgentContextError('not_found', 'Ask the publisher to consent to this viewer and share the current packet revision; verify project access.', access.status);
  if (access.status === 403) return new AgentContextError('view_only', 'Ask a project editor to publish a consented packet.', access.status);
  return new AgentContextError('reorientation_required', 'Reorient with the current project access and admit a fresh baseline.', access.status);
}

/** Recheck project access and packet consent on every request; generic pm reads never see the packet store. */
async function contextRoute(req: AuthRequest, res: Response, input: { action: 'list' | 'get' | 'publish' | 'revoke' } | { action: 'resume'; kind: 'resume' }): Promise<void> {
  const { action } = input;
  res.setHeader('Cache-Control', 'no-store, private');
  try {
    const principal = req.user!.userId;
    const project = uuid(routeParam(req, 'projectId'));
    const access = await verifyProjectAccess(principal, project);
    if (!access) hiddenContext();
    if (action === 'publish' && access.permission !== 'edit') throw new AgentContextError('view_only', 'Ask a project editor to publish a consented packet.', 403);
    const body = req.body as Record<string, unknown> | undefined;
    if (action === 'resume') {
      const id = uuid(routeParam(req, 'packetId'));
      const revision = uuid(req.query.revision);
      // Preserve the typed stale-revision refusal before opening a bound provider.
      await getAgentContext(project, principal, id, revision);
      const result = await readAuthorizedProject(principal, project, input.kind, reader =>
        buildResumePacketFromHistory(reader, { project, principal, id, revision }, {
          ...(req.query.cursor === undefined ? {} : { cursor: typeof req.query.cursor === 'string' ? req.query.cursor : '' }),
          budget: req.query.budget === undefined ? 12288 : Number(req.query.budget),
        }, () => getAgentContext(project, principal, id, revision)), undefined, { packet: { id, revision } });
      res.json(result);
      return;
    }
    const result = action === 'list'  ? await listAgentContexts(project, principal, req.query.offset === undefined ? 0 : typeof req.query.offset === 'string' && /^\d+$/.test(req.query.offset) ? Number(req.query.offset) : Number.NaN)
      : action === 'get' ? await getAgentContext(project, principal, uuid(routeParam(req, 'packetId')), uuid(req.query.revision))
      : action === 'revoke' ? await revokeAgentContext(project, principal, uuid(routeParam(req, 'packetId')), uuid(body?.revision))
      : await publishAgentContext(project, principal, body, body?.id === undefined && body?.revision === undefined ? undefined : { id: uuid(body?.id), revision: uuid(body?.revision) });
    res.status(action === 'publish' ? 201 : 200).json(result);
  } catch (error) {
    const refusal = contextRefusal(error);
    res.status(refusal.status).json({ error: refusal.message, code: refusal.code, remedy: refusal.remedy });
  }
}

/** Install authenticated scope routes before the general tracker command dispatcher. */
export function registerAgentContextRoutes(router: Router): void {
  registerProjectRead(router, '/agent-context', 'project-metadata', (req, res) => contextRoute(req, res, { action: 'list' }));
  registerProjectRead(router, '/agent-context/:packetId/resume', 'resume', (req, res, kind) => contextRoute(req, res, { action: 'resume', kind }));
  registerProjectRead(router, '/agent-context/:packetId', 'project-metadata', (req, res) => contextRoute(req, res, { action: 'get' }));
  router.post('/agent-context', (req: AuthRequest, res) => contextRoute(req, res, { action: 'publish' }));
  router.delete('/agent-context/:packetId', (req: AuthRequest, res) => contextRoute(req, res, { action: 'revoke' }));
}
