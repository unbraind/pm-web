import { ProjectReadError, readAuthorizedProject } from '../services/authorized-project-reads.js';
import { routeParam } from './route-params.js';
import { ContractExplorerError, contractPageNumber, exploreContracts, reviewContract } from '../contract-explorer.js';
/** Reauthorize every inspection and preview; never pass request data to a command dispatcher. */
async function contractRoute(req, res, review) {
    res.setHeader('Cache-Control', 'no-store, private');
    try {
        const result = await readAuthorizedProject(req.user.userId, routeParam(req, 'projectId'), async (reader, access) => {
            const adapter = { kind: 'directory', describe: reader.contracts };
            return review
                ? reviewContract(adapter, typeof req.body?.action === 'string' ? req.body.action : '', req.body?.input, access.permission)
                : exploreContracts(adapter, { action: req.query.action === undefined ? undefined : typeof req.query.action === 'string' ? req.query.action : '', offset: contractPageNumber(req.query.offset), limit: contractPageNumber(req.query.limit) });
        }, undefined, { exact: true });
        res.json(result);
    }
    catch (error) {
        const refusal = error instanceof ContractExplorerError ? error
            : error instanceof ProjectReadError && error.status === 404 ? new ContractExplorerError('not_found', 'Select a project shared with your account.', 404)
                : new ContractExplorerError('unavailable', 'Check project access and backend connectivity, then refresh capabilities.', 503);
        res.status(refusal.status).json({ code: refusal.code, error: refusal.message, remedy: refusal.remedy });
    }
}
/** Mount scoped inspection and review endpoints under the authenticated pm router. */
export function registerContractExplorerRoutes(router) {
    router.get('/contracts', (req, res) => contractRoute(req, res, false));
    router.post('/contracts/review', (req, res) => contractRoute(req, res, true));
}
//# sourceMappingURL=contract-explorer.js.map