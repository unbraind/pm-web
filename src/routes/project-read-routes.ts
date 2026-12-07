import type { Response, Router } from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import { PROJECT_READ_POLICIES, type ProjectReadKind } from '../services/project-read-policy.ts';

type ReadMethod = 'GET' | 'HEAD';
type RouteRegistration = 'get' | 'head' | 'all';
type ExpressRoute = ReturnType<Router['route']> & { path: unknown; methods: Record<string, boolean> };

const declaredKinds = new WeakMap<object, ProjectReadKind>();

/** Register a real Express route and pass the same declared kind to its handler. */
export function registerProjectRead<K extends ProjectReadKind>(router: Router, path: string, kind: K,
  handle: (req: AuthRequest, res: Response, kind: K) => unknown, method: RouteRegistration = 'get'): void {
  const route = router.route(path);
  declaredKinds.set(route, kind);
  route[method]((req: AuthRequest, res) => handle(req, res, kind));
}

/** The flat pm router's effective read routes, including Express's implicit HEAD and all-method routes. */
export function listProjectReadRoutes(router: Router): { path: string; methods: ReadMethod[]; kind: ProjectReadKind }[] {
  const result = [];
  const seen = new Set<string>();
  type Layer = { route?: ExpressRoute; handle?: { stack?: unknown } };
  for (const layer of router.stack as Layer[]) {
    const route = layer.route;
    if (!route) {
      if (Array.isArray(layer.handle?.stack)) throw new Error('Declare nested project reads on the pm router before mounting.');
      continue;
    }
    const { get, head, _all } = route.methods;
    if (!get && !head && !_all) continue;
    if (typeof route.path !== 'string') throw new Error('Project read routes must have a concrete string pattern.');
    const kind = declaredKinds.get(route);
    if (!kind || !Object.hasOwn(PROJECT_READ_POLICIES, kind)) throw new Error(`Missing read kind for ${route.path}`);
    const methods: ReadMethod[] = get || _all ? ['GET', 'HEAD'] : ['HEAD'];
    for (const method of methods) {
      const key = `${method} ${route.path.toLowerCase()}`;
      if (seen.has(key)) throw new Error(`Duplicate read kind for ${key}`);
      seen.add(key);
    }
    result.push({ path: route.path, methods, kind });
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}
