import { ProjectReadError, readAuthorizedHistory } from '../services/authorized-project-reads.ts';
import { buildResumePacket } from '../services/resume-packets.ts';
import type { Router, Response } from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import { verifyProjectAccess } from './projects.ts';
import { routeParam } from './route-params.ts';
import { AgentContextError } from '../agent-context.ts';
import { getAgentContext, hiddenContext, listAgentContexts, publishAgentContext, revokeAgentContext } from '../services/agent-context.ts';

/** Validate opaque UUID bindings before PostgreSQL can produce a storage diagnostic. */
function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new AgentContextError('invalid_input', 'Supply the packet id and exact revision from the authorized packet list.', 400);
  return value;
}

/** Bind selected histories to the live grant and require current packet consent at response admission. */
async function resumeContext(req: AuthRequest, principal: string, project: string) {
  const id = uuid(routeParam(req, 'packetId')), revision = uuid(req.query.revision);
  const options = {
    ...(req.query.cursor === undefined ? {} : { cursor: typeof req.query.cursor === 'string' ? req.query.cursor : '' }),
    budget: req.query.budget === undefined ? 12288 : Number(req.query.budget),
  };
  const consent = () => getAgentContext(project, principal, id, revision);
  return readAuthorizedHistory(principal, project, reader =>
    buildResumePacket(reader, { project, principal, id, revision }, options, async () => {
      if (!await verifyProjectAccess(principal, project)) hiddenContext();
      return consent();
    }), { id, revision });
}

/** Recheck project access and packet consent on every request; generic pm reads never see the packet store. */
async function contextRoute(req: AuthRequest, res: Response, action: 'list' | 'get' | 'publish' | 'revoke' | 'resume'): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, private');
  try {
    const principal = req.user!.userId;
    const project = uuid(routeParam(req, 'projectId'));
    const access = await verifyProjectAccess(principal, project);
    if (!access) hiddenContext();
    if (action === 'publish' && access.permission !== 'edit') throw new AgentContextError('view_only', 'Ask a project editor to publish a consented packet.', 403);
    const body = req.body as Record<string, unknown> | undefined;
    const result = action === 'resume' ? await resumeContext(req, principal, project) : action === 'list' ? await listAgentContexts(project, principal, req.query.offset === undefined ? 0 : typeof req.query.offset === 'string' && /^\d+$/.test(req.query.offset) ? Number(req.query.offset) : Number.NaN)
      : action === 'get' ? await getAgentContext(project, principal, uuid(routeParam(req, 'packetId')), uuid(req.query.revision))
      : action === 'revoke' ? await revokeAgentContext(project, principal, uuid(routeParam(req, 'packetId')), uuid(body?.revision))
      : await publishAgentContext(project, principal, body, body?.id === undefined && body?.revision === undefined ? undefined : { id: uuid(body?.id), revision: uuid(body?.revision) });
    res.status(action === 'publish' ? 201 : 200).json(result);
  } catch (error) {
    const refusal = error instanceof AgentContextError ? error : error instanceof ProjectReadError
      ? new AgentContextError(error.status === 404 ? 'not_found' : 'reorientation_required', 'Refresh current project access and admit a fresh baseline.', error.status)
      : new AgentContextError('unavailable', 'Check project storage availability and retry.', 503);
    res.status(refusal.status).json({ error: refusal.message, code: refusal.code, remedy: refusal.remedy });
  }
}

/** Install authenticated scope routes before the general tracker command dispatcher. */
export function registerAgentContextRoutes(router: Router): void {
  router.get('/agent-context', (req: AuthRequest, res) => contextRoute(req, res, 'list'));
  router.get('/agent-context/:packetId/resume', (req: AuthRequest, res) => contextRoute(req, res, 'resume'));
  router.get('/agent-context/:packetId', (req: AuthRequest, res) => contextRoute(req, res, 'get'));
  router.post('/agent-context', (req: AuthRequest, res) => contextRoute(req, res, 'publish'));
  router.delete('/agent-context/:packetId', (req: AuthRequest, res) => contextRoute(req, res, 'revoke'));
}
