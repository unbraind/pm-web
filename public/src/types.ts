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

/** A project as the list endpoint returns it. `permission` is the viewer's own capability (`view` or `edit`) and pages test it before offering a change. */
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

/**
 * One work item. Several fields exist in two spellings (camelCase, snake_case, kebab-case) because the pm CLI and
 * older servers emit different keys, so read them with `a || b` as the views do.
 */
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

/** A comment on an item. The text sits in `text`, `content` or `body` depending on which pm version wrote it, so the first one that is set is shown. */
export interface Comment {
  text?: string;
  content?: string;
  body?: string;
  timestamp?: string;
  created_at?: string;
}

/** One line of an item's history page. `index` identifies the entry where the server numbers them; `message` or `action` says what happened. */
export interface HistoryEntry {
  index?: number;
  author?: string;
  message?: string;
  action?: string;
  timestamp?: string;
  created_at?: string;
}

/**
 * A dependency of an item as `pm deps` reports it. The other item is `targetId` or `id`; the relation is `rel` or
 * `relationship` and is read as `blocked_by` when neither is present.
 */
export interface Dependency {
  targetId?: string;
  id?: string;
  rel?: string;
  relationship?: string;
  targetTitle?: string;
  title?: string;
}

/** A node of the graph view as the graph exporter wrote it. The title and type are read out of `properties`; the id stands in for a missing title. */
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

/** An edge of the graph view from one node id to another. `type` names the relation (BLOCKED_BY, PARENT_OF, ...) and decides the edge's colour. */
export interface GraphRelationship {
  from: string;
  to: string;
  type: string;
  properties?: Record<string, unknown>;
}

/**
 * The graph of one project as one answer. `source` says who built it: `pm-graph` when the project has the extension
 * and `pm-web` when the server projected the items itself.
 */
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

/** A learning recorded on an item. The text sits in `text` or `content`; when neither is set the raw entry is shown. */
export interface Learning {
  text?: string;
  content?: string;
  timestamp?: string;
  created_at?: string;
}

/** A user who has the project open, as the presence channel reports them. `displayName` is what the presence bar shows. */
export interface PresenceUser {
  userId: string;
  displayName: string;
  currentView: string;
  connectedAt: string;
}

/** A note attached to an item. The text sits in `text` or `content`, whichever the server filled. */
export interface Note {
  text?: string;
  content?: string;
  timestamp?: string;
  created_at?: string;
}

/** A test command of an item. The command sits in `command` or `cmd`; `description` explains it and is often absent. */
export interface TestEntry {
  command?: string;
  cmd?: string;
  description?: string;
}

/** A file touched by an item. The path sits in `path` or `name`; `scope` is an optional label shown beside it. */
export interface FileEntry {
  path?: string;
  name?: string;
  scope?: string;
}

/** A share of one project. `id` or `shareId` is what revoking needs; the grantee is an `email`, a group or a `userId`. */
export interface Share {
  id?: string;
  shareId?: string;
  email?: string;
  groupName?: string;
  groupId?: string;
  userId?: string;
  permission?: string;
}

/** A sharing group. `members` is filled only by the detail answer; the list shows `memberCount` instead. */
export interface Group {
  id: string;
  name: string;
  description?: string;
  members?: GroupMember[];
  memberCount?: number;
}

/** One member of a sharing group. Who was added is the `userId` or the `email`; `displayName` is shown in place of a missing one. */
export interface GroupMember {
  id?: string;
  userId?: string;
  displayName?: string;
  email?: string;
}

/** The filter state of the Items view: one string per dimension, an empty string meaning no restriction. The keys are mirrored into the URL, so they are read in a fixed order. */
export interface ItemFilters {
  status: string;
  type: string;
  priority: string;
  sprint: string;
  release: string;
  assignee: string;
  tag: string;
}

/**
 * The workflow of a project: its item types and statuses and the one status each of open, closed and canceled. A project
 * driven by a schema-capable extension reports `extension_types_unavailable` instead of a type list.
 */
export interface ProjectSchema {
  types: string[];
  /** A schema-capable extension has no declarative type inventory. */
  extension_types_unavailable?: true;
  statuses: string[];
  /** The statuses that end the work on an item, those of the project's own included. */
  finishedStatuses?: string[];
  openStatus: string;
  closeStatus: string;
  canceledStatus: string;
}

/**
 * The whole state of the single-page app, which views read and change directly. `searchQuery` is the text as typed
 * while `searchResults` holds the answer of the last search; `calOffset` counts the months the calendar lies from
 * the current one.
 */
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

/** A user as the admin page lists them. Unlike `User`, `is_admin` and `has_github_token` are always present because the page must show both for every row. */
export interface AdminUser {
  id: string;
  email: string;
  display_name?: string;
  is_admin: boolean;
  has_github_token: boolean;
  created_at: string;
  updated_at?: string;
}

/** A project as the admin page lists it, with the owner and the GitHub link that the ordinary project list leaves out. */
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

/** A sharing group as the admin page lists it, with the owner's address. */
export interface AdminGroup {
  id: string;
  name: string;
  description?: string;
  owner_email: string;
  /** See `GroupSummary.member_count` in api-types.ts — a string, not a number. */
  member_count: string;
  created_at: string;
}

/** The kinds of toast; each one selects a colour through the `toast-<type>` class. */
export type ToastType = 'info' | 'success' | 'error';

/** Union of every navigation view key the SPA router can display. */
export type ViewName =
  | 'projects' | 'items' | 'create' | 'activity' | 'search'
  | 'stats' | 'calendar' | 'context' | 'graph' | 'sharing' | 'groups'
  | 'health' | 'dedupe' | 'validate' | 'settings' | 'github'
  | 'export' | 'normalize' | 'shared' | 'templates' | 'comments-audit'
  | 'config' | 'guide' | 'plan' | 'decision-inbox' | 'agent-context';
