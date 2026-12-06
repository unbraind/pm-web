import type { Router, Response } from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import { ProjectReadError, readAuthorizedProject } from '../services/authorized-project-reads.ts';
import { routeParam } from './route-params.ts';
import { ContractExplorerError, contractPageNumber, type ContractAdapter, exploreContracts, reviewContract } from '../contract-explorer.ts';

/** Reauthorize every inspection and preview; never pass request data to a command dispatcher. */
async function contractRoute(req: AuthRequest, res: Response, review: boolean): Promise<void> {
  res.setHeader('Cache-Control', 'no-store, private');
  try {
    const result = await readAuthorizedProject(req.user!.userId, routeParam(req, 'projectId'), async (reader, access) => {
      const adapter: ContractAdapter = { kind: 'directory', describe: reader.contracts };
      return review
        ? reviewContract(adapter, typeof req.body?.action === 'string' ? req.body.action : '', req.body?.input, access.permission)
        : exploreContracts(adapter, { action: req.query.action === undefined ? undefined : typeof req.query.action === 'string' ? req.query.action : '', offset: contractPageNumber(req.query.offset), limit: contractPageNumber(req.query.limit) });
    }, undefined, { exact: true });
    res.json(result);
  } catch (error) {
    const refusal = error instanceof ContractExplorerError ? error
      : error instanceof ProjectReadError && error.status === 404 ? new ContractExplorerError('not_found', 'Select a project shared with your account.', 404)
        : new ContractExplorerError('unavailable', 'Check project access and backend connectivity, then refresh capabilities.', 503);
    res.status(refusal.status).json({ code: refusal.code, error: refusal.message, remedy: refusal.remedy });
  }
}
/** Mount scoped inspection and review endpoints under the authenticated pm router. */
export function registerContractExplorerRoutes(router: Router): void {
  router.get('/contracts', (req: AuthRequest, res) => contractRoute(req, res, false));
  router.post('/contracts/review', (req: AuthRequest, res) => contractRoute(req, res, true));
}
