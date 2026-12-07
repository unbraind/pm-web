import { projectAccessFailure } from '../services/project-read-error.js';
import { readAuthorizedProject } from '../services/authorized-project-reads.js';
import { registerProjectRead } from './project-read-routes.js';
import { routeParam } from './route-params.js';
import { ContractExplorerError, contractPageNumber, exploreContracts, reviewContract } from '../contract-explorer.js';
/** Reauthorize every inspection and preview; never pass request data to a command dispatcher. */
async function contractRoute(req, res, kind, review) {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
        const result = await readAuthorizedProject(req.user.userId, routeParam(req, 'projectId'), kind, async (reader, access) => {
            const adapter = { kind: 'directory', describe: reader.contracts };
            return review
                ? reviewContract(adapter, typeof req.body?.action === 'string' ? req.body.action : '', req.body?.input, access.permission)
                : exploreContracts(adapter, { action: req.query.action === undefined ? undefined : typeof req.query.action === 'string' ? req.query.action : '', offset: contractPageNumber(req.query.offset), limit: contractPageNumber(req.query.limit) });
        });
        res.json(result);
    }
    catch (error) {
        const access = projectAccessFailure(error);
        const refusal = error instanceof ContractExplorerError ? error
            : access ? new ContractExplorerError(access.status === 404 ? 'not_found' : access.status === 409 ? 'conflict' : 'view_only', access.status === 404 ? 'Select a project shared with your account.' : 'Refresh the current project access, then retry.', access.status)
                : new ContractExplorerError('unavailable', 'Check project access and backend connectivity, then refresh capabilities.', 503);
        res.status(refusal.status).json({ code: refusal.code, error: refusal.message, remedy: refusal.remedy });
    }
}
/** Mount scoped inspection and review endpoints under the authenticated pm router. */
export function registerContractExplorerRoutes(router) {
    registerProjectRead(router, '/contracts', 'contracts', (req, res, kind) => contractRoute(req, res, kind, false));
    router.post('/contracts/review', (req, res) => contractRoute(req, res, 'contracts', true));
}
//# sourceMappingURL=contract-explorer.js.map