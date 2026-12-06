import type { Pool, PoolClient } from 'pg';
import type { PermissionProposal } from '../permission-impact.ts';

/** The same effective grant projection serves live requests and hypothetical share replacements. */
export interface ProjectAccess {
  id: string; name: string; slug: string; description: string; prefix: string;
  ownerUserId: string; permission: 'edit' | 'view';
}

/** Optional audience and exact revision to admit in the same SQL snapshot as the project grant. */
export interface ProjectPacketBinding { id: string; revision: string }

/** Resolve a bounded principal set in one query; live requests and group previews use identical grant semantics. */
export async function readProjectAccesses(db: Pool | PoolClient, users: string[], projectId: string, proposal?: PermissionProposal, packet?: ProjectPacketBinding): Promise<Map<string, ProjectAccess>> {
  const result = await db.query<ProjectAccess & { principal: string }>(`WITH principals AS (SELECT unnest($2::uuid[]) AS principal), grants AS (
    SELECT u.principal,CASE WHEN ps.id=$3 THEN $4 ELSE ps.permission END AS permission
    FROM principals u JOIN pm_project_shares ps ON ps.project_id=$1 AND (
      ps.shared_with_user_id=u.principal OR ps.shared_with_group_id IN (
        SELECT group_id FROM pm_group_members WHERE user_id=u.principal))
  ) SELECT p.id,p.name,p.slug,p.description,p.prefix,p.user_id AS "ownerUserId",
    CASE WHEN p.user_id=u.principal OR EXISTS(SELECT 1 FROM grants WHERE principal=u.principal AND permission='edit') THEN 'edit' ELSE 'view' END AS permission,u.principal
    FROM pm_projects p CROSS JOIN principals u WHERE p.id=$1 AND (p.user_id=u.principal OR EXISTS(SELECT 1 FROM grants WHERE principal=u.principal AND permission IN ('edit','view')))
    ${packet ? `AND EXISTS (SELECT 1 FROM pm_agent_context pc WHERE pc.project_id=p.id AND pc.id=$5 AND pc.revision=$6
      AND (pc.publisher=u.principal OR u.principal=ANY(pc.viewers)))` : ''}`,
  [projectId, users, proposal?.shareId ?? null, proposal?.permission ?? null, ...(packet ? [packet.id, packet.revision] : [])]);
  return new Map(result.rows.map(({ principal, ...access }) => [principal, access]));
}

/** Resolve one live request through the same authoritative effective-grant query as previews. */
export async function readProjectAccess(db: Pool | PoolClient, userId: string, projectId: string, proposal?: PermissionProposal, packet?: ProjectPacketBinding): Promise<ProjectAccess | null> {
  const principal = userId.toLowerCase();
  return (await readProjectAccesses(db, [principal], projectId, proposal, packet)).get(principal) ?? null;
}
