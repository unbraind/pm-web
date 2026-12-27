// ═══════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════

/** The signed-in application user, as returned by the auth/session endpoints. */
export interface User {
  id: string;
  email: string;
  display_name?: string;
  is_admin?: boolean;
  has_github_token?: boolean;
  created_at?: string;
}

export interface Project {
  /** Current project capability returned by the project API. */
  permission?: string;
  id: string;
  name: string;
  slug: string;
  prefix: string;
  description?: string;
  created_at: string;
  updated_at?: string;
}

export interface Item {
  id: string;
  title: string;
  type?: string;
  status?: string;
  priority?: number;
  description?: string;
  body?: string;
  tags?: string[];
  parent?: string;
  deadline?: string;
  assignee?: string;
  sprint?: string;
  release?: string;
  estimated_minutes?: number;
  acceptance_criteria?: string;
  acceptanceCriteria?: string;
  claimedBy?: string;
  created_at?: string;
  updated_at?: string;
  reporter?: string;
  component?: string;
  severity?: string;
  risk?: string;
  goal?: string;
  environment?: string;
  blockedBy?: string;
  blockedReason?: string;
  reproSteps?: string;
  expectedResult?: string;
  'blocked-by'?: string;
  'blocked-reason'?: string;
  blocked_reason?: string;
  'repro-steps'?: string;
  'expected-result'?: string;
}

export interface Comment {
  text?: string;
  content?: string;
  body?: string;
  timestamp?: string;
  created_at?: string;
}

export interface HistoryEntry {
  index?: number;
  author?: string;
  message?: string;
  action?: string;
  timestamp?: string;
  created_at?: string;
}

export interface Dependency {
  targetId?: string;
  id?: string;
  rel?: string;
  relationship?: string;
  targetTitle?: string;
  title?: string;
}

export interface GraphNode {
  id: string;
  labels?: string[];
  properties?: {
    title?: string;
    type?: string;
    status?: string;
    priority?: number | null;
    [key: string]: unknown;
  };
}

export interface GraphRelationship {
  from: string;
  to: string;
  type: string;
  properties?: Record<string, unknown>;
}

export interface ProjectGraph {
  /** Logical workspace recorded by the pinned graph exporter. */
  workspace?: string;
  /** Project key recorded by the pinned graph exporter. */
  projectKey?: string;
  generatedAt?: string;
  source?: string;
  nodes?: GraphNode[];
  relationships?: GraphRelationship[];
}

export interface Learning {
  text?: string;
  content?: string;
  timestamp?: string;
  created_at?: string;
}

export interface PresenceUser {
  userId: string;
  displayName: string;
  currentView: string;
  connectedAt: string;
}

export interface Note {
  text?: string;
  content?: string;
  timestamp?: string;
  created_at?: string;
}

export interface TestEntry {
  command?: string;
  cmd?: string;
  description?: string;
}

export interface FileEntry {
  path?: string;
  name?: string;
  scope?: string;
}

export interface Share {
  id?: string;
  shareId?: string;
  email?: string;
  groupName?: string;
  groupId?: string;
  userId?: string;
  permission?: string;
}

export interface Group {
  id: string;
  name: string;
  description?: string;
  members?: GroupMember[];
  memberCount?: number;
}

export interface GroupMember {
  id?: string;
  userId?: string;
  displayName?: string;
  email?: string;
}

export interface Stats {
  total?: number;
  byStatus?: Record<string, number>;
  byType?: Record<string, number>;
}

/** A single project-health issue from `pm health`. */
export interface HealthIssue {
  message?: string;
  description?: string;
  /** Issue kind reported by `pm health` (e.g. `history_drift`). */
  type?: string;
}

export interface HealthData {
  score?: number;
  issues?: HealthIssue[];
  summary?: string;
}

export interface ItemFilters {
  status: string;
  type: string;
  priority: string;
  sprint: string;
  release: string;
  assignee: string;
  tag: string;
}

export interface ProjectSchema {
  types: string[];
  /** A schema-capable extension has no declarative type inventory. */
  extension_types_unavailable?: true;
  statuses: string[];
  openStatus: string;
  closeStatus: string;
  canceledStatus: string;
}

export interface AppState {
  user: User | null;
  projects: Project[];
  currentProject: Project | null;
  currentView: string;
  authTab: string;
  items: Item[];
  itemFilters: ItemFilters;
  searchQuery: string;
  searchResults: Item[];
  searchMode: string;
  calOffset: number;
  schema: ProjectSchema | null;
}

export interface AdminUser {
  id: string;
  email: string;
  display_name?: string;
  is_admin: boolean;
  has_github_token: boolean;
  created_at: string;
  updated_at?: string;
}

export interface AdminProject {
  id: string;
  name: string;
  slug: string;
  prefix: string;
  description?: string;
  owner_email: string;
  owner_display_name?: string;
  github_owner?: string;
  github_repo?: string;
  github_sync_enabled?: boolean;
  created_at: string;
  updated_at?: string;
}

export interface AdminGroup {
  id: string;
  name: string;
  description?: string;
  owner_email: string;
  /** See `GroupSummary.member_count` in api-types.ts — a string, not a number. */
  member_count: string;
  created_at: string;
}

export type ToastType = 'info' | 'success' | 'error';

/** Union of every navigation view key the SPA router can display. */
export type ViewName =
  | 'projects' | 'items' | 'create' | 'activity' | 'search'
  | 'stats' | 'calendar' | 'context' | 'graph' | 'sharing' | 'groups'
  | 'health' | 'dedupe' | 'validate' | 'settings' | 'github'
  | 'export' | 'normalize' | 'shared' | 'templates' | 'comments-audit'
  | 'config' | 'guide' | 'plan' | 'decision-inbox' | 'agent-context';
