import type { Response, Router } from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import { type ProjectReadKind } from '../services/project-read-policy.ts';
type ReadMethod = 'GET' | 'HEAD';
type RouteRegistration = 'get' | 'head' | 'all';
/** Register a real Express route and pass the same declared kind to its handler. */
export declare function registerProjectRead<K extends ProjectReadKind>(router: Router, path: string, kind: K, handle: (req: AuthRequest, res: Response, kind: K) => unknown, method?: RouteRegistration): void;
/** The flat pm router's effective read routes, including Express's implicit HEAD and all-method routes. */
export declare function listProjectReadRoutes(router: Router): {
    path: string;
    methods: ReadMethod[];
    kind: ProjectReadKind;
}[];
export {};
