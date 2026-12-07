import { projectAccessFailure } from '../services/project-read-error.js';
import { readAuthorizedProject } from '../services/authorized-project-reads.js';
import { registerProjectRead } from './project-read-routes.js';
import { EvidenceInspectionError, parseEvidenceInspection } from '../evidence-inspection.js';
import { routeParam } from './route-params.js';
/** Mount live read-only inspection before generic mutation dispatch; authorization is refreshed per call. */
export function registerEvidenceInspectionRoutes(router) {
    registerProjectRead(router, '/evidence/:item', 'evidence', async (req, res, kind) => {
        res.setHeader('Cache-Control', 'no-store, private');
        try {
            const result = await readAuthorizedProject(req.user.userId, routeParam(req, 'projectId'), kind, reader => {
                if (req.method !== 'GET' && req.method !== 'HEAD')
                    throw new EvidenceInspectionError('unsupported', 'This backend exposes read-only evidence inspection. Use pm-evidence with an authorized editor for mutations.', 405);
                if (Object.hasOwn(req.query, 'item'))
                    throw new EvidenceInspectionError('invalid_input', 'Select the item through the route and use only offset, limit and budget query fields.');
                const values = { ...req.query, item: routeParam(req, 'item') };
                for (const key of ['offset', 'limit', 'budget'])
                    if (typeof values[key] === 'string' && /^\d+$/.test(values[key]))
                        values[key] = Number(values[key]);
                const input = parseEvidenceInspection(values);
                return reader.evidence(input);
            });
            res.json(result);
        }
        catch (error) {
            const access = projectAccessFailure(error);
            const refusal = error instanceof EvidenceInspectionError ? error
                : access ? new EvidenceInspectionError(access.status === 404 ? 'not_found' : access.status === 409 ? 'conflict' : 'unsupported', access.status === 404 ? 'Select a project shared with your account.' : 'Refresh the current project access, then retry.', access.status)
                    : new EvidenceInspectionError('unavailable', 'Check project access and tracker availability, then refresh.', 503);
            res.status(refusal.status).json({ code: refusal.code, error: refusal.message, remedy: refusal.remedy });
        }
    }, 'all');
}
//# sourceMappingURL=evidence-inspection.js.map