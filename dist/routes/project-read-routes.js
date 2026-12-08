import { PROJECT_READ_POLICIES } from '../services/project-read-policy.js';
const declaredKinds = new WeakMap();
/** Register a real Express route and pass the same declared kind to its handler. */
export function registerProjectRead(router, path, kind, handle, method = 'get') {
    const route = router.route(path);
    declaredKinds.set(route, kind);
    route[method]((req, res) => handle(req, res, kind));
}
/** The flat pm router's effective read routes, including Express's implicit HEAD and all-method routes. */
export function listProjectReadRoutes(router) {
    const result = [];
    const seen = new Set();
    for (const layer of router.stack) {
        const route = layer.route;
        if (!route) {
            if (Array.isArray(layer.handle?.stack))
                throw new Error('Declare nested project reads on the pm router before mounting.');
            continue;
        }
        const { get, head, _all } = route.methods;
        if (!get && !head && !_all)
            continue;
        if (typeof route.path !== 'string')
            throw new Error('Project read routes must have a concrete string pattern.');
        const kind = declaredKinds.get(route);
        if (!kind || !Object.hasOwn(PROJECT_READ_POLICIES, kind))
            throw new Error(`Missing read kind for ${route.path}`);
        const methods = get || _all ? ['GET', 'HEAD'] : ['HEAD'];
        for (const method of methods) {
            const key = `${method} ${route.path.toLowerCase()}`;
            if (seen.has(key))
                throw new Error(`Duplicate read kind for ${key}`);
            seen.add(key);
        }
        result.push({ path: route.path, methods, kind });
    }
    return result.sort((a, b) => a.path.localeCompare(b.path));
}
//# sourceMappingURL=project-read-routes.js.map