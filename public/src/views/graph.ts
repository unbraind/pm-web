// ═══════════════════════════════════════════════════════════════
// GRAPH VIEW — Obsidian-quality immersive knowledge & dependency graph
// ═══════════════════════════════════════════════════════════════
import { api } from '../api.js';
import { state } from '../state.js';
import type { GraphNode, GraphRelationship, ProjectGraph } from '../types.js';
import { escHtml } from '../utils.js';
import { toast } from '../components/toast.js';
import { showModal, hideModal } from '../components/modals.js';
import { browserWindow } from '../browser-window.js';
import { GraphCanvas, type CanvasNode, type CanvasEdge, type LayoutMode, tagColorMapFromFreq } from './graph-canvas.js';

type GraphResponse = {
  graph?: ProjectGraph;
  extensionAvailable?: boolean;
  canProvision?: boolean;
  extensionError?: string;
};

type GraphFilter = {
  query:     string;
  kind:      'all' | 'items' | 'facets' | 'external' | 'unlinked';
  rel:       string;
  direction: 'all' | 'incoming' | 'outgoing' | 'connected';
  scope:     'all' | 'focus';
  depth:     string;  // '1' through '5'
  colorMode: 'status' | 'type' | 'tag';
  depMode:   boolean;
  layout:    LayoutMode;
  edgeBundling: boolean;
  statusFilter: string;  // '' = all, or specific status
};

// ── Module state ──────────────────────────────────────────────
let currentGraph: GraphResponse | null = null;
let selectedNodeId = '';
const canvasRef: { current: GraphCanvas | null } = { current: null };
let physicsLabel = 'Reflow';
let graphSyncInFlight = false;

/** Record whether a graph sync is running, outside the async sync function. */
function setGraphSyncInFlight(active: boolean): void {
  graphSyncInFlight = active;
}
let infoDrawerOpen   = false;
let relDrawerOpen    = false;
let filterOpen       = false;
let physicsOpen      = false;

let filter: GraphFilter = {
  query:        '',
  kind:         'items',
  rel:          'all',
  direction:    'all',
  scope:        'all',
  depth:        '1',
  colorMode:    'status',
  depMode:      false,
  layout:       'force',
  edgeBundling: false,
  statusFilter: '',
};

let selectedItemCache: Record<string, unknown> | null = null;
let criticalPath: Set<string> = new Set();

const DEP_REL_TYPES = new Set([
  'DEPENDS_ON',
  'BLOCKED_BY',
  'BLOCKS',
  'PARENT',
  'PARENT_OF',
  'CHILD',
  'CHILD_OF',
  'RELATED',
  'RELATES_TO',
]);

// ── Context menu ──────────────────────────────────────────────
let ctxMenuEl: HTMLDivElement | null = null;

function removeCtxMenu(): void {
  if (ctxMenuEl) { ctxMenuEl.remove(); ctxMenuEl = null; }
}

/** Builds and shows the right-click context menu for a graph node, with actions to open the item, select and focus, show its neighborhood, expand two hops, and copy its id. */
function showCtxMenu(nodeId: string, x: number, y: number): void {
  removeCtxMenu();
  const graph = currentGraph?.graph || {};
  const nodes = graph.nodes || [];
  const byId  = new Map(nodes.map((n) => [n.id, n]));
  const node  = byId.get(nodeId);
  const isItem = node ? isItemNode(node) : false;

  const menu = document.createElement('div');
  menu.className = 'graph-ctx-menu';
  // The menu shows node ids and titles (private item data) and is inserted
  // straight into <body>, outside the blocked #main-app region, so it must
  // carry the replay-privacy attribute itself.
  menu.setAttribute('data-umami-block', '');
  menu.style.left = `${Math.min(x, window.innerWidth - 180)}px`;
  menu.style.top  = `${Math.min(y, window.innerHeight - 160)}px`;

  const btn = (icon: string, label: string, action: () => void, danger = false): HTMLButtonElement => {
    const b = document.createElement('button');
    b.className = 'graph-ctx-item' + (danger ? ' danger' : '');
    b.innerHTML = `<span style="opacity:0.6;font-size:11px">${icon}</span>${escHtml(label)}`;
    b.addEventListener('click', () => { removeCtxMenu(); action(); });
    return b;
  };

  if (isItem) {
    menu.appendChild(btn('⊡', 'Open Item', () => browserWindow().__app?.openItemDetail(nodeId)));
    const sep1 = document.createElement('div'); sep1.className = 'graph-ctx-sep'; menu.appendChild(sep1);
  }
  menu.appendChild(btn('⊙', 'Select & Focus', () => {
    selectedNodeId = nodeId;
    filter = { ...filter, scope: 'focus' };
    canvasRef.current?.setSelected(nodeId);
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
    if (!infoDrawerOpen) {
      infoDrawerOpen = true;
      document.getElementById('graph-info-drawer')?.classList.add('open');
      document.getElementById('graph-info-toggle')?.classList.add('active');
    }
  }));
  menu.appendChild(btn('⊕', 'Show Neighborhood', () => {
    selectedNodeId = nodeId;
    filter = { ...filter, scope: 'focus', depth: '1' };
    canvasRef.current?.setSelected(nodeId);
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
  }));
  menu.appendChild(btn('⊛', 'Expand 2 Hops', () => {
    selectedNodeId = nodeId;
    filter = { ...filter, scope: 'focus', depth: '2' };
    canvasRef.current?.setSelected(nodeId);
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
  }));
  const sep2 = document.createElement('div'); sep2.className = 'graph-ctx-sep'; menu.appendChild(sep2);
  menu.appendChild(btn('⊞', 'Copy ID', () => { void navigator.clipboard?.writeText(nodeId); }));

  document.body.appendChild(menu);
  ctxMenuEl = menu;

  const dismiss = (ev: MouseEvent) => {
    if (!menu.contains(ev.target as Node)) {
      removeCtxMenu();
      document.removeEventListener('mousedown', dismiss);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
}

// ── Node helpers ──────────────────────────────────────────────
function nodeTitle(node: GraphNode): string {
  return String(node.properties?.title || node.id);
}

/** Returns a display type for a node, preferring the `kind` property, then `type`, then a non-core label, defaulting to 'Item'. */
function nodeType(node: GraphNode): string {
  return String(
    node.properties?.kind
    || node.properties?.type
    || node.labels?.find((l) => l !== 'PmItem' && l !== 'PmFacet')
    || 'Item',
  );
}

function nodeStatus(node: GraphNode): string {
  return String(node.properties?.status || 'unknown');
}

function isItemNode(node: GraphNode): boolean {
  return Boolean(node.labels?.includes('PmItem') || !node.id.includes(':'));
}

function isFacetNode(node: GraphNode): boolean {
  return Boolean(node.labels?.includes('PmFacet'));
}

function nodeLane(node: GraphNode): CanvasNode['lane'] {
  if (isFacetNode(node)) return 'facet';
  if (node.labels?.includes('ExternalPmItem')) return 'external';
  return 'item';
}

/** Extracts a short user-facing error message from a raw error string (JSON detail, title, or code, otherwise the trimmed raw text), returning an empty string when the error is just the missing pm-graph extension. */
function compactError(raw: string | undefined): string {
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as { title?: string; detail?: string; code?: string };
    const message = parsed.detail || parsed.title || parsed.code || '';
    return message.includes('does not expose command path "pm-graph"') ? '' : message;
  } catch {
    const message = raw.replace(/\s+/g, ' ').trim();
    return message.includes('does not expose command path "pm-graph"') ? '' : message;
  }
}

// ── Graph data processing ─────────────────────────────────────

/** Returns the set of ids directly connected to the given node (plus the node itself) across the provided relationships. */
function directNeighborIds(nodeId: string, rels: GraphRelationship[]): Set<string> {
  const ids = new Set<string>([nodeId]);
  for (const r of rels) {
    if (r.from === nodeId) ids.add(r.to);
    if (r.to   === nodeId) ids.add(r.from);
  }
  return ids;
}

/** Returns the neighbor id(s) on the other end of a relationship relative to a node, filtered by traversal direction (incoming, outgoing, or connected). */
function walkDirectionMatch(rel: GraphRelationship, nodeId: string, dir: GraphFilter['direction']): string[] {
  if (dir === 'incoming') {
    return rel.to === nodeId ? [rel.from] : [];
  }
  if (dir === 'outgoing') {
    return rel.from === nodeId ? [rel.to] : [];
  }
  return rel.to === nodeId ? [rel.from] : rel.from === nodeId ? [rel.to] : [];
}

/** Performs a bounded breadth-first traversal out to `depth` hops from a node, returning all reachable ids (including the node itself) while respecting the traversal direction. */
function expandedNeighborIds(nodeId: string, rels: GraphRelationship[], depth: number, direction: GraphFilter['direction']): Set<string> {
  const ids = new Set<string>([nodeId]);
  let frontier = new Set<string>([nodeId]);
  const dir = direction === 'all' ? 'connected' : direction;
  for (let d = 0; d < depth; d++) {
    const next = new Set<string>();
    for (const r of rels) {
      for (const f of frontier) {
        for (const n of walkDirectionMatch(r, f, dir)) {
          if (!ids.has(n)) next.add(n);
        }
      }
    }
    for (const id of next) ids.add(id);
    frontier = next;
    if (!frontier.size) break;
  }
  return ids;
}

/** Counts both endpoints of every relationship, returning a map of node id to its total edge degree (incrementing the count for both `from` and `to`). */
function degreeMap(rels: GraphRelationship[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rels) {
    m.set(r.from, (m.get(r.from) || 0) + 1);
    m.set(r.to,   (m.get(r.to)   || 0) + 1);
  }
  return m;
}

/** Retain relationship properties that have a visible value in either graph panel. */
function visibleRelationshipProperties(rel: GraphRelationship): Array<[string, unknown]> {
  return rel.properties
    ? Object.entries(rel.properties).filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
    : [];
}

function isDependencyRel(rel: GraphRelationship): boolean {
  return DEP_REL_TYPES.has(rel.type);
}

function blockingPair(rel: GraphRelationship): { blocked: string; blocker: string } | null {
  if (rel.type === 'BLOCKS') return { blocked: rel.to, blocker: rel.from };
  if (rel.type === 'DEPENDS_ON' || rel.type === 'BLOCKED_BY') return { blocked: rel.from, blocker: rel.to };
  return null;
}

/** Maps a relationship type to a human-readable dependency label (for example 'Depends on'), falling back to the lowercased type with underscores replaced by spaces. */
function dependencyLabel(rel: GraphRelationship): string {
  const labels: Record<string, string> = {
    DEPENDS_ON: 'Depends on',
    BLOCKED_BY: 'Blocked by',
    BLOCKS: 'Blocks',
    PARENT: 'Parent',
    PARENT_OF: 'Parent of',
    CHILD: 'Child',
    CHILD_OF: 'Child of',
    RELATED: 'Related',
    RELATES_TO: 'Related to',
  };
  return labels[rel.type] ?? rel.type.replace(/_/g, ' ').toLowerCase();
}

/** Computes the critical (longest) dependency path through the given relationships and returns its node ids as a set, or an empty set when there is no multi-step chain. */
function computeCriticalPath(rels: GraphRelationship[]): Set<string> {
  const depRels = rels.filter(isDependencyRel);
  if (!depRels.length) return new Set();

  const blockedBy = new Map<string, Set<string>>();
  const allIds = new Set<string>();
  for (const r of depRels) {
    const pair = blockingPair(r);
    if (!pair) continue;
    if (!blockedBy.has(pair.blocked)) blockedBy.set(pair.blocked, new Set());
    blockedBy.get(pair.blocked)!.add(pair.blocker);
    allIds.add(pair.blocked);
    allIds.add(pair.blocker);
  }

  const memo = new Map<string, string[]>();
  /** Memoized depth-first search returning the longest chain of blockers starting from the given id, guarding against cycles with a visited set. */
  function longestPathFrom(id: string, seen = new Set<string>()): string[] {
    if (memo.has(id)) return memo.get(id)!;
    if (seen.has(id)) return [id];
    const nextSeen = new Set(seen);
    nextSeen.add(id);
    const prereqs = [...(blockedBy.get(id) ?? new Set<string>())];
    if (!prereqs.length) {
      memo.set(id, [id]);
      return [id];
    }
    const bestPrereq = prereqs
      .map((prereq) => longestPathFrom(prereq, nextSeen))
      .sort((a, b) => b.length - a.length)[0] ?? [];
    const path = [id, ...bestPrereq];
    memo.set(id, path);
    return path;
  }

  const longest = [...allIds]
    .map((id) => longestPathFrom(id))
    .sort((a, b) => b.length - a.length)[0] ?? [];
  return longest.length < 2 ? new Set() : new Set(longest);
}

/** Builds per-node dependency stats from blocking relationships, mapping each node id to the sets of items that block it and that it blocks. */
function blockerStats(rels: GraphRelationship[]): Map<string, { blockers: Set<string>; blocked: Set<string> }> {
  const stats = new Map<string, { blockers: Set<string>; blocked: Set<string> }>();
  const entry = (id: string) => {
    if (!stats.has(id)) stats.set(id, { blockers: new Set(), blocked: new Set() });
    return stats.get(id)!;
  };
  for (const rel of rels) {
    const pair = blockingPair(rel);
    if (!pair) continue;
    entry(pair.blocked).blockers.add(pair.blocker);
    entry(pair.blocker).blocked.add(pair.blocked);
  }
  return stats;
}

/** Applies the current filters (dep mode, focus neighborhood, node kind, status, text query, relationship type, and direction) to a graph, returning the surviving nodes, relationships, and the set of all connected node ids. */
function visibleGraph(graph: ProjectGraph): { nodes: GraphNode[]; rels: GraphRelationship[]; connected: Set<string> } {
  const nodes = graph.nodes || [];
  let rels     = graph.relationships || [];
  const connected = connectedNodeIds(rels);

  // Dep mode: restrict to dependency/block edges
  if (filter.depMode) {
    rels = rels.filter(isDependencyRel);
  }

  const focusIds = selectedNodeId && filter.scope === 'focus'
    ? expandedNeighborIds(selectedNodeId, rels, Number(filter.depth), filter.direction)
    : null;

  const q = filter.query.trim().toLowerCase();

  const depConnected = filter.depMode
    ? new Set(rels.flatMap((r) => [r.from, r.to]))
    : null;

  const nodeVisible = (n: GraphNode): boolean => {
    if (depConnected && !depConnected.has(n.id)) return false;
    if (focusIds && !focusIds.has(n.id)) return false;
    if (filter.kind === 'items'    && !isItemNode(n))                          return false;
    if (filter.kind === 'facets'   && !isFacetNode(n))                        return false;
    if (filter.kind === 'external' && !n.labels?.includes('ExternalPmItem'))  return false;
    if (filter.kind === 'unlinked' && (!isItemNode(n) || connected.has(n.id))) return false;
    if (filter.statusFilter && nodeStatus(n) !== filter.statusFilter) return false;
    if (!q) return true;
    const hay = [n.id, nodeTitle(n), nodeType(n), nodeStatus(n),
      (n.properties?.tags as string[] | undefined)?.join(' ') || ''].join(' ').toLowerCase();
    return hay.includes(q);
  };

  const visNodes = nodes.filter(nodeVisible);
  const visIds   = new Set(visNodes.map((n) => n.id));

  const visRels = rels.filter((r) => {
    if (!visIds.has(r.from) || !visIds.has(r.to)) return false;
    if (filter.rel !== 'all' && r.type !== filter.rel) return false;
    if (!selectedNodeId || filter.direction === 'all') return true;
    if (filter.direction === 'incoming') return r.to   === selectedNodeId;
    if (filter.direction === 'outgoing') return r.from === selectedNodeId;
    return r.from === selectedNodeId || r.to === selectedNodeId;
  });

  return { nodes: visNodes, rels: visRels, connected };
}

// ── Shared graph helpers ─────────────────────────────────────

/** Returns the set of node ids that appear as either endpoint of any relationship in the given list. */
function connectedNodeIds(rels: GraphRelationship[]): Set<string> {
  return new Set(rels.flatMap((r) => [r.from, r.to]));
}

/** Counts how many times each relationship type appears, returning a type-to-count record. */
function countRelTypes(rels: GraphRelationship[]): Record<string, number> {
  return rels.reduce<Record<string, number>>((acc, r) => { acc[r.type] = (acc[r.type] || 0) + 1; return acc; }, {});
}

/** Counts how many nodes fall into each type category, returning a type-to-count record. */
function countNodeTypes(nodes: GraphNode[]): Record<string, number> {
  return nodes.reduce<Record<string, number>>((acc, n) => {
    const t = nodeType(n); acc[t] = (acc[t] || 0) + 1; return acc;
  }, {});
}

/** Converts a single graph node into a canvas display node with the given edge degree, copying id, label, type, status, lane, degree, and tags. */
function nodeToCanvasNode(n: GraphNode, degree: number): CanvasNode {
  return {
    id:       n.id,
    label:    nodeTitle(n),
    type:     nodeType(n),
    status:   nodeStatus(n),
    lane:     nodeLane(n),
    degree,
    tags:     Array.isArray(n.properties?.tags)
      ? (n.properties.tags as unknown[]).map(String)
      : [],
  };
}

/** Destroys the current canvas instance and re-renders the graph view from scratch. */
function refreshGraph(): void {
  canvasRef.current?.destroy();
  canvasRef.current = null;
  void renderGraphView();
}

/** Close a dependency dialog and preserve its opener through the full graph reload. */
async function refreshGraphAfterDialog(id: string): Promise<void> {
  hideModal(id);
  const opener = document.activeElement;
  await renderGraphView();
  if (opener instanceof HTMLElement && opener.id) {
    document.getElementById(opener.id)?.focus({ preventScroll: true });
  }
}

/** Displays an error message on a form-error element, extracting the message from an unknown catch value. */
function displayFormError(errEl: HTMLElement | null, err: unknown): void {
  if (errEl) { errEl.textContent = err instanceof Error ? err.message : String(err); errEl.style.display = ''; }
}

/** Reads the four physics-slider input elements from the DOM, returning null for any that are missing. */
function getPhysicsInputs(): {
  rep: HTMLInputElement | null;
  linkDist: HTMLInputElement | null;
  linkStr: HTMLInputElement | null;
  gravity: HTMLInputElement | null;
} {
  return {
    rep:      document.getElementById('graph-physics-repulsion') as HTMLInputElement | null,
    linkDist: document.getElementById('graph-physics-linkdist')  as HTMLInputElement | null,
    linkStr:  document.getElementById('graph-physics-linkstr')   as HTMLInputElement | null,
    gravity:  document.getElementById('graph-physics-gravity')   as HTMLInputElement | null,
  };
}

// ── Canvas data conversion ────────────────────────────────────

/** Converts graph nodes into canvas display nodes, attaching each node's edge degree (computed from the relationships) so the renderer can size them. */
function toCanvasNodes(nodes: GraphNode[], rels: GraphRelationship[]): CanvasNode[] {
  const deg = degreeMap(rels);
  return nodes.map((n) => {
    const cn = nodeToCanvasNode(n, deg.get(n.id) || 0);
    cn.priority = n.properties?.priority !== undefined ? Number(n.properties.priority) : undefined;
    cn.assignee = n.properties?.assignee ? String(n.properties.assignee) : undefined;
    return cn;
  });
}

function toCanvasEdges(rels: GraphRelationship[]): CanvasEdge[] {
  return rels.map((r) => ({ from: r.from, to: r.to, type: r.type }));
}

// ── Info panel rendering ──────────────────────────────────────

/** Renders the graph-coverage HTML: a linked-item percentage bar, the external cross-project reference count, and the top relationship type with its edge count. */
function renderCoverage(
  itemNodes: GraphNode[],
  rels: GraphRelationship[],
  connected: Set<string>,
  relCounts: Record<string, number>,
): string {
  const linked    = itemNodes.filter((n) => connected.has(n.id)).length;
  const linkedPct = itemNodes.length > 0 ? Math.round((linked / itemNodes.length) * 100) : 0;
  const unlinked  = itemNodes.length - linked;
  const external  = new Set(
    rels.flatMap((r) => [r.from, r.to]).filter((id) => id.includes(':external') || id.startsWith('external:'))
  ).size;
  const top = Object.entries(relCounts).sort((a, b) => b[1] - a[1])[0];
  const topRelLabel = top?.[0]
    ? top[0].replace(/^HAS_/, '').replace(/_/g, ' ').slice(0, 8)
    : 'None';
  return `
    <div class="graph-coverage-grid">
      <div class="graph-coverage-card">
        <span>Linked</span>
        <strong>${linkedPct}%</strong>
        <div class="graph-coverage-bar"><div class="graph-coverage-fill" style="width:${linkedPct}%"></div></div>
        <em>${linked} of ${itemNodes.length} items</em>
      </div>
      <div class="graph-coverage-card">
        <span>External</span>
        <strong>${external}</strong>
        <em>Cross-project refs</em>
      </div>
      <div class="graph-coverage-card" title="${escHtml(top?.[0] || 'None')} (${top?.[1] ?? 0} edges)">
        <span>Top rel</span>
        <strong>${escHtml(topRelLabel)}</strong>
        <em>${top?.[1] ?? 0} edges</em>
      </div>
    </div>`;
}

/** Renders the selected-node HTML panel, including metadata, action buttons, blocker counts, the property grid, tags, an optional description, and its direct relationships. */
function renderSelectedNode(
  node: GraphNode | undefined,
  rels: GraphRelationship[],
  byId: Map<string, GraphNode>,
  fullItem?: Record<string, unknown>,
): string {
  if (!node) return '<div class="graph-node-empty">Click any node in the graph to inspect it.</div>';

  const outgoing = rels.filter((r) => r.from === node.id);
  const incoming = rels.filter((r) => r.to   === node.id);
  const direct   = [...outgoing, ...incoming];
  const blocks = blockerStats(rels).get(node.id) ?? { blockers: new Set<string>(), blocked: new Set<string>() };

  const props = [
    ['Status',   nodeStatus(node)],
    ['Type',     nodeType(node)],
    ['Priority', node.properties?.priority ?? ''],
    ['Assignee', node.properties?.assignee ?? ''],
    ['Sprint',   node.properties?.sprint   ?? ''],
    ['Release',  node.properties?.release  ?? ''],
    ['Deadline', node.properties?.deadline ?? ''],
    ['Updated',  node.properties?.updated_at ?? ''],
  ].filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '');

  const tags = Array.isArray(node.properties?.tags)
    ? (node.properties.tags as unknown[]).map(String).filter(Boolean) : [];

  return `
    <div class="graph-selected">
      <div class="graph-selected-title">${escHtml(nodeTitle(node))}</div>
      <div class="graph-selected-meta">${escHtml(node.id)} · ${escHtml(nodeType(node))} · ${escHtml(nodeStatus(node))}</div>
      <div class="graph-selected-actions">
        ${isItemNode(node) ? `<button class="btn btn-secondary btn-sm" id="graph-open-selected">Open Item</button>` : ''}
        <button class="btn btn-ghost btn-sm" id="graph-clear-selected">Clear</button>
      </div>
      <div class="graph-selected-counts"><span>${outgoing.length} outgoing</span><span>${incoming.length} incoming</span></div>
      ${blocks.blockers.size || blocks.blocked.size ? `
      <div class="graph-blocker-strip">
        <span><strong>${blocks.blockers.size}</strong> blockers</span>
        <span><strong>${blocks.blocked.size}</strong> blocked by this</span>
        ${criticalPath.has(node.id) ? '<span class="critical">critical path</span>' : ''}
      </div>` : ''}
      <div class="graph-property-grid">
        ${props.map(([l, v]) => `<div class="graph-property-row"><span>${escHtml(String(l))}</span><strong>${escHtml(String(v))}</strong></div>`).join('')}
      </div>
      ${tags.length > 0 ? `<div class="graph-tag-list">${tags.map((t) => `<button class="graph-tag-chip" data-graph-query="${escHtml(t)}">${escHtml(t)}</button>`).join('')}</div>` : ''}
      ${fullItem?.body ? `
  <div class="graph-panel-title graph-panel-title-spaced">Description</div>
  <div style="font-size:12px;color:var(--app-text-secondary);line-height:1.6;white-space:pre-wrap;max-height:120px;overflow-y:auto;padding:8px;background:var(--pm-sheet);border-radius:var(--pm-radius-sm);border:1px solid var(--pm-rule)">${escHtml(String(fullItem.body).slice(0,500))}${String(fullItem.body).length > 500 ? '…' : ''}</div>
` : ''}
      ${blocks.blockers.size || blocks.blocked.size ? `
      <div class="graph-panel-title graph-panel-title-spaced">Blockers</div>
      <div class="graph-blocker-list">
        ${[...blocks.blockers].slice(0, 8).map((id) => `<button class="graph-blocker-row blocker" data-graph-node-id="${escHtml(id)}"><span>Blocked by</span><strong>${escHtml(nodeTitle(byId.get(id) || { id }))}</strong></button>`).join('')}
        ${[...blocks.blocked].slice(0, 8).map((id) => `<button class="graph-blocker-row blocked" data-graph-node-id="${escHtml(id)}"><span>Blocks</span><strong>${escHtml(nodeTitle(byId.get(id) || { id }))}</strong></button>`).join('')}
      </div>` : ''}
      <div class="graph-panel-title graph-panel-title-spaced">Direct Relationships</div>
      ${direct.length === 0
        ? '<div class="graph-node-empty">No relationships.</div>'
        : direct.slice(0, 16).map((r) => {
            const otherId = r.from === node.id ? r.to : r.from;
            const other   = byId.get(otherId);
            const dir     = r.from === node.id ? '→' : '←';
            // Show any non-trivial relationship properties (e.g. weight, since, note)
            const relProps = visibleRelationshipProperties(r);
            const propHint = relProps.length > 0
              ? ` <span style="font-size:10px;color:var(--app-text-muted);opacity:0.8">[${relProps.slice(0,3).map(([k,v])=>`${k}:${escHtml(String(v))}`).join(', ')}]</span>`
              : '';
            return `<button class="graph-neighbor" data-graph-node-id="${escHtml(otherId)}"><span class="graph-rel-badge">${escHtml(r.type)}</span> ${dir} <strong>${escHtml(nodeTitle(other || { id: otherId }))}</strong>${propHint}</button>`;
          }).join('') + (direct.length > 16 ? `<div class="graph-limit-note">+${direct.length - 16} more — use Focus scope to narrow</div>` : '')}
    </div>`;
}

/** Renders the neighborhood HTML for the selected node, showing clickable one-hop and two-hop neighbor chips. */
function renderPaths(
  node: GraphNode | undefined,
  rels: GraphRelationship[],
  byId: Map<string, GraphNode>,
): string {
  if (!node) return '<div class="graph-node-empty">Select a node to explore paths.</div>';
  const oneHop = directNeighborIds(node.id, rels);
  oneHop.delete(node.id);
  const twoHop = expandedNeighborIds(node.id, rels, 2, 'connected');
  for (const id of oneHop) twoHop.delete(id);
  twoHop.delete(node.id);

  const chips = (ids: Set<string>) =>
    Array.from(ids).slice(0, 10).map((id) => {
      const t = byId.get(id);
      return `<button class="graph-path-chip" data-graph-node-id="${escHtml(id)}">${escHtml(nodeTitle(t || { id }))}</button>`;
    }).join('');

  return `
    <div class="graph-path-section"><div class="graph-path-label">One hop (${oneHop.size})</div><div class="graph-path-chips">${chips(oneHop) || '<span>None.</span>'}</div></div>
    <div class="graph-path-section"><div class="graph-path-label">Two hops (${twoHop.size})</div><div class="graph-path-chips">${chips(twoHop) || '<span>None.</span>'}</div></div>`;
}

/** Renders the item-hubs HTML, listing the top eight most-connected items by degree with their outgoing and incoming edge counts. */
function renderHubs(nodes: GraphNode[], rels: GraphRelationship[]): string {
  const deg = degreeMap(rels);
  const hubs = nodes.filter(isItemNode)
    .map((n) => ({ n, d: deg.get(n.id) || 0, out: rels.filter((r) => r.from === n.id).length, inn: rels.filter((r) => r.to === n.id).length }))
    .filter((e) => e.d > 0)
    .sort((a, b) => b.d - a.d || nodeTitle(a.n).localeCompare(nodeTitle(b.n)))
    .slice(0, 8);
  if (!hubs.length) return '<div class="graph-node-empty">No linked item hubs yet.</div>';
  return hubs.map((e) => `
    <button class="graph-insight-row" data-graph-node-id="${escHtml(e.n.id)}">
      <span><strong>${escHtml(nodeTitle(e.n))}</strong><em>${escHtml(e.n.id)}</em></span>
      <b>${e.d}</b>
      <small>${e.out}↑ ${e.inn}↓</small>
    </button>`).join('');
}

/** Renders the dependency-blocker HTML, listing the top eight items that block or are blocked by the most other items and flagging those on the critical path. */
function renderBlockingInsights(nodes: GraphNode[], rels: GraphRelationship[]): string {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const stats = blockerStats(rels);
  const rows = [...stats.entries()]
    .map(([id, value]) => ({ id, ...value, node: byId.get(id) }))
    .filter((row) => row.node && isItemNode(row.node) && (row.blockers.size || row.blocked.size))
    .sort((a, b) => b.blocked.size - a.blocked.size || b.blockers.size - a.blockers.size || nodeTitle(a.node!).localeCompare(nodeTitle(b.node!)))
    .slice(0, 8);
  if (!rows.length) return '<div class="graph-node-empty">No dependency blockers in this view.</div>';
  return rows.map((row) => `
    <button class="graph-insight-row${criticalPath.has(row.id) ? ' critical' : ''}" data-graph-node-id="${escHtml(row.id)}">
      <span><strong>${escHtml(nodeTitle(row.node!))}</strong><em>${escHtml(row.id)}</em></span>
      <b>${row.blocked.size}</b>
      <small>${row.blockers.size} blockers · ${row.blocked.size} items blocked${criticalPath.has(row.id) ? ' · critical path' : ''}</small>
    </button>`).join('');
}

/** Renders the dependency-chains HTML: the longest dependency chains, potential cycle warnings, and root blockers, with critical-path highlighting. */
function renderDependencyChains(nodes: GraphNode[], rels: GraphRelationship[]): string {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depRels = rels.filter(isDependencyRel);
  if (!depRels.length) {
    return '<div class="graph-node-empty">No dependency chains in this view.</div>';
  }

  const blockersByItem = new Map<string, string[]>();
  const blockedByItem = new Map<string, string[]>();
  for (const rel of depRels) {
    const pair = blockingPair(rel);
    if (!pair) continue;
    blockersByItem.set(pair.blocked, [...(blockersByItem.get(pair.blocked) ?? []), pair.blocker]);
    blockedByItem.set(pair.blocker, [...(blockedByItem.get(pair.blocker) ?? []), pair.blocked]);
  }

  const cycleStarts = new Set<string>();
  const leafBlockers = [...blockedByItem.entries()]
    .filter(([id, blocked]) => blocked.length > 0 && !(blockersByItem.get(id)?.length))
    .map(([id, blocked]) => ({ id, blocked: blocked.length }))
    .sort((a, b) => b.blocked - a.blocked || nodeTitle(byId.get(a.id) || { id: a.id }).localeCompare(nodeTitle(byId.get(b.id) || { id: b.id })))
    .slice(0, 4);

  /** Depth-first trace of a dependency chain from the given id, recording detected cycle starts and returning the longest chain of blockers found. */
  function traceFrom(id: string, seen = new Set<string>()): string[] {
    if (seen.has(id)) {
      cycleStarts.add(id);
      return [id];
    }
    const nextSeen = new Set(seen);
    nextSeen.add(id);
    const blockers = blockersByItem.get(id) ?? [];
    if (!blockers.length) return [id];
    const best = blockers
      .map((blocker) => traceFrom(blocker, nextSeen))
      .sort((a, b) => b.length - a.length)[0] ?? [];
    return [id, ...best];
  }

  const chains = [...new Set([...blockersByItem.keys(), ...blockedByItem.keys()])]
    .map((id) => traceFrom(id))
    .filter((chain) => chain.length > 1)
    .sort((a, b) => b.length - a.length || nodeTitle(byId.get(a[0]) || { id: a[0] }).localeCompare(nodeTitle(byId.get(b[0]) || { id: b[0] })))
    .slice(0, 3);

  const chainRows = chains.map((chain) => {
    const isCritical = chain.some((id) => criticalPath.has(id));
    return `
      <button class="graph-chain-row${isCritical ? ' critical' : ''}" data-graph-node-id="${escHtml(chain[0])}">
        <span>${chain.map((id) => escHtml(nodeTitle(byId.get(id) || { id }))).join('<i>←</i>')}</span>
        <small>${chain.length} items · ${isCritical ? 'critical dependency chain' : 'dependency chain'}</small>
      </button>`;
  }).join('');

  const cycleRows = [...cycleStarts].slice(0, 3).map((id) => `
    <button class="graph-chain-row warning" data-graph-node-id="${escHtml(id)}">
      <span>${escHtml(nodeTitle(byId.get(id) || { id }))}</span>
      <small>Potential dependency cycle detected from this item.</small>
    </button>`).join('');

  const leafRows = leafBlockers.map(({ id, blocked }) => `
    <button class="graph-chain-row root" data-graph-node-id="${escHtml(id)}">
      <span>${escHtml(nodeTitle(byId.get(id) || { id }))}</span>
      <small>Root blocker for ${blocked} item${blocked === 1 ? '' : 's'}.</small>
    </button>`).join('');

  return `
    <div class="graph-chain-list">
      ${chainRows || '<div class="graph-node-empty">No multi-step dependency chains.</div>'}
      ${cycleRows}
      ${leafRows}
    </div>`;
}

/** Renders the full graph-analysis info panel HTML by composing the coverage, selected node, neighborhood, hubs, blockers, dependency-chain, and node/relationship count sections. */
function renderInfoPanel(data: GraphResponse, fullItem?: Record<string, unknown>): string {
  const graph     = data.graph || {};
  const nodes     = graph.nodes || [];
  const rels      = graph.relationships || [];
  const byId      = new Map(nodes.map((n) => [n.id, n]));
  const connected = connectedNodeIds(rels);
  const itemNodes = nodes.filter(isItemNode);
  const relCounts = countRelTypes(rels);
  const selectedNode = selectedNodeId ? byId.get(selectedNodeId) : undefined;

  const typeCounts = countNodeTypes(nodes);

  return `
    <div class="graph-panel-title">Graph Coverage</div>
    ${renderCoverage(itemNodes, rels, connected, relCounts)}
    <div class="graph-panel-title graph-panel-title-spaced">Selected Node</div>
    ${renderSelectedNode(selectedNode, rels, byId, fullItem)}
    <div class="graph-panel-title graph-panel-title-spaced">Neighborhood</div>
    ${renderPaths(selectedNode, rels, byId)}
    <div class="graph-panel-title graph-panel-title-spaced">Item Hubs</div>
    <div class="graph-insight-list">${renderHubs(nodes, rels)}</div>
    <div class="graph-panel-title graph-panel-title-spaced">Dependency Blockers</div>
    <div class="graph-insight-list">${renderBlockingInsights(nodes, rels)}</div>
    <div class="graph-panel-title graph-panel-title-spaced">Dependency Chains</div>
    ${renderDependencyChains(nodes, rels)}
    <div class="graph-panel-title graph-panel-title-spaced">Nodes by Type</div>
    <div class="graph-type-list">
      ${Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).map(([t, c]) => `<div class="graph-type-row"><span>${escHtml(t)}</span><strong>${c}</strong></div>`).join('') || '<div class="graph-node-empty">No items.</div>'}
    </div>
    <div class="graph-panel-title graph-panel-title-spaced">Relationships by Type</div>
    <div class="graph-type-list">
      ${Object.entries(relCounts).sort((a, b) => b[1] - a[1]).map(([t, c]) => `<div class="graph-type-row"><span>${escHtml(t)}</span><strong>${c}</strong></div>`).join('') || '<div class="graph-node-empty">No relationships.</div>'}
    </div>`;
}

// ── Rel list (inside bottom drawer) ──────────────────────────

/** Renders the relationship list shown in the bottom drawer: add/remove dependency buttons and up to 100 filtered relationship rows, each linking its two endpoints. */
function renderRelList(data: GraphResponse): string {
  const graph = data.graph || {};
  const nodes = graph.nodes || [];
  const byId  = new Map(nodes.map((n) => [n.id, n]));
  const { rels: visRels } = visibleGraph(graph);

  const editBtns = `
    <div class="graph-rel-edit-bar">
      <button class="btn btn-secondary btn-sm" id="graph-add-dep-btn">+ Add dependency</button>
      <button class="btn btn-ghost btn-sm" id="graph-remove-dep-btn">− Remove Dependency</button>
    </div>`;

  if (!visRels.length) {
    return editBtns + '<div class="graph-node-empty" style="padding:14px 0">No relationships match current filters.</div>';
  }

  const rows = visRels.slice(0, 100).map((r) => {
    const from = byId.get(r.from);
    const to   = byId.get(r.to);
    const relProps = visibleRelationshipProperties(r);
    const propHtml = relProps.length > 0
      ? `<div class="graph-rel-props">${relProps.slice(0, 4).map(([k, v]) => `<span><em>${escHtml(k)}</em> ${escHtml(String(v))}</span>`).join('')}</div>`
      : '';
    return `
      <button class="graph-rel-row" data-graph-from-id="${escHtml(r.from)}" data-graph-to-id="${escHtml(r.to)}" data-graph-rel-type="${escHtml(r.type)}">
        <div><div class="graph-rel-title">${escHtml(nodeTitle(from || { id: r.from }))}</div><div class="graph-rel-id">${escHtml(r.from)}</div></div>
        <div class="graph-rel-type">${escHtml(r.type)}${propHtml}</div>
        <div><div class="graph-rel-title">${escHtml(nodeTitle(to || { id: r.to }))}</div><div class="graph-rel-id">${escHtml(r.to)}</div></div>
      </button>`;
  }).join('');
  const limitNote = visRels.length > 100
    ? `<div class="graph-limit-note" style="padding:10px 0">Showing 100 of ${visRels.length} — use filters to narrow.</div>`
    : '';
  return editBtns + rows + limitNote;
}

// ── Immersive shell ───────────────────────────────────────────

/** Returns whether the given preset id (knowledge, dependency, unlinked, metadata, critical, or tags) matches the current filter configuration. */
function graphPresetActive(id: string): boolean {
  if (id === 'knowledge') {
    return !filter.depMode && (filter.kind === 'items' || filter.kind === 'all') && filter.rel === 'all' && filter.scope === 'all' && filter.colorMode === 'status';
  }
  if (id === 'dependency') return filter.depMode;
  if (id === 'unlinked') return filter.kind === 'unlinked';
  if (id === 'metadata') return filter.kind === 'facets' || (filter.kind === 'all' && !filter.depMode && filter.colorMode !== 'tag');
  if (id === 'critical') return filter.depMode && filter.scope === 'focus' && Boolean(selectedNodeId);
  if (id === 'tags') return !filter.depMode && filter.colorMode === 'tag';
  return false;
}

/** Renders the preset rail toolbar HTML, with one button per view preset (Knowledge, Dependencies, Unlinked, Tags, Metadata, Critical) showing live counts and active state. */
function renderGraphPresets(depRels: GraphRelationship[], isolatedCount: number): string {
  const allNodes = currentGraph?.graph?.nodes ?? [];
  const tagSet = new Set<string>();
  for (const n of allNodes) {
    const tags = Array.isArray(n.properties?.tags) ? (n.properties.tags as unknown[]).map(String) : [];
    for (const t of tags) tagSet.add(t);
  }
  const facetCount = allNodes.filter(isFacetNode).length;
  const presets = [
    { id: 'knowledge', label: 'Knowledge', value: String(allNodes.length) },
    { id: 'dependency', label: 'Dependencies', value: String(depRels.length) },
    { id: 'unlinked', label: 'Unlinked', value: String(isolatedCount) },
    { id: 'tags', label: 'Tags', value: tagSet.size ? String(tagSet.size) : 'none' },
    { id: 'metadata', label: 'Metadata', value: facetCount ? String(facetCount) : 'none' },
    { id: 'critical', label: 'Critical', value: criticalPath.size ? String(criticalPath.size) : 'pick node' },
  ];
  return `
    <div class="graph-preset-rail" role="toolbar" aria-label="Graph views">
      ${presets.map((preset) => `
        <button class="graph-preset-btn${graphPresetActive(preset.id) ? ' active' : ''}" data-graph-preset="${preset.id}" aria-label="${escHtml(preset.label)}: ${escHtml(preset.value)}" title="${escHtml(preset.label)}">
          <span>${escHtml(preset.label)}</span>
          <strong>${escHtml(preset.value)}</strong>
        </button>`).join('')}
    </div>`;
}

/** Renders the full immersive graph shell HTML: the canvas host, the top HUD bar with search and presets, physics controls, filter overlay, legend, info drawer, and relationship drawer. */
function renderGraphShell(data: GraphResponse): string {
  const graph      = data.graph || {};
  const nodes      = graph.nodes || [];
  const rels       = graph.relationships || [];
  const itemNodes  = nodes.filter(isItemNode);
  const facetNodes = nodes.filter(isFacetNode);
  const connected  = connectedNodeIds(rels);
  const isolated   = itemNodes.filter((n) => !connected.has(n.id)).length;
  const relCounts  = countRelTypes(rels);
  const relOptions = Object.keys(relCounts).sort();
  const errText    = compactError(data.extensionError);
  const { rels: visRels } = visibleGraph(graph);
  const depRels    = rels.filter(isDependencyRel);

  return `
    <div class="graph-immersive-wrap">

      <!-- Canvas (fills entire wrap) -->
      <div class="graph-canvas-host" id="graph-canvas-host"></div>

      <!-- Top HUD bar -->
      <div class="graph-hud-top">
        <div class="graph-hud-left">
          <div style="display:flex;align-items:center;gap:8px;">
            <button class="graph-hud-btn graph-back-btn" id="graph-back-btn" title="Exit graph view" style="padding:4px 9px;font-size:11px">← Back</button>
            <div class="graph-hud-title">
              ◎ Knowledge Graph
              <span class="graph-mode-chip${data.extensionAvailable ? ' neo4j' : ''}">
                ${data.extensionAvailable ? 'pm-graph' : 'built-in'}
              </span>
            </div>
          </div>
          <div class="graph-hud-stats">
            <span><b>${itemNodes.length}</b> items</span>
            <span><b>${rels.length}</b> edges</span>
            <span><b>${facetNodes.length}</b> facets</span>
            ${isolated > 0 ? `<span class="graph-hud-warn"><b>${isolated}</b> unlinked</span>` : ''}
          </div>
        </div>
        <div class="graph-hud-center">
          <div class="graph-search-hud">
            <span class="graph-search-hud-icon">⌕</span>
            <input class="graph-search-hud-input" id="graph-filter-query" type="text" placeholder="Search nodes… (Ctrl+F)" value="${escHtml(filter.query)}" autocomplete="off">
          </div>
          ${renderGraphPresets(depRels, isolated)}
        </div>
        <div class="graph-hud-right">
          <button class="graph-hud-btn" id="graph-refresh" title="Reload graph data (R)">↻</button>
          ${data.canProvision ? `<button class="graph-hud-btn" id="graph-sync-btn" title="Run backend graph sync (S)">${graphSyncInFlight ? 'Syncing…' : '⧉ Sync'}</button>` : ''}
          ${data.canProvision && !data.extensionAvailable ? '<button class="graph-hud-btn" id="graph-provision-btn" title="Install and enable pm-graph for this project">Enable pm-graph</button>' : ''}
          <button class="graph-hud-btn" id="graph-fit-btn" title="Fit all in view (F)">⊡ Fit</button>
          <button class="graph-hud-btn" id="graph-physics-btn" title="Reflow layout (Space)">${physicsLabel}</button>
          <button class="graph-hud-btn" id="graph-export-png" title="Export as PNG">PNG</button>
          <div class="graph-hud-select-wrap">
            <select class="graph-hud-select" id="graph-layout-select" title="Layout mode">
              <option value="force"${filter.layout === 'force' ? ' selected' : ''}>Force</option>
              <option value="hierarchical"${filter.layout === 'hierarchical' ? ' selected' : ''}>Hierarchy</option>
            </select>
          </div>
          <button class="graph-hud-btn${filter.edgeBundling ? ' active' : ''}" id="graph-bundle-btn" title="Toggle edge bundling">Bundle</button>
          <button class="graph-hud-btn${physicsOpen ? ' active' : ''}" id="graph-physics-panel-toggle" title="Physics controls">⚡ Physics</button>
          <button class="graph-hud-btn${filterOpen ? ' active' : ''}" id="graph-filter-toggle" title="Toggle filters (G)">⚙ Filters</button>
          <button class="graph-hud-btn${infoDrawerOpen ? ' active' : ''}" id="graph-info-toggle" title="Toggle analysis panel (I)">⊞ Info</button>
          <button class="graph-hud-btn${relDrawerOpen ? ' active' : ''}" id="graph-rel-toggle" title="Show all relationships">⇄ Rels</button>
        </div>
      </div>

      <!-- Physics controls panel (bottom-left, above filter overlay) -->
      <div class="graph-physics-panel${physicsOpen ? ' open' : ''}" id="graph-physics-panel">
        <div class="graph-filter-overlay-header">
          <span>⚡ Physics Controls</span>
          <button class="graph-filter-close-btn" id="graph-physics-close">✕</button>
        </div>
        <div class="graph-physics-body">
          <div class="graph-physics-row">
            <label>Repulsion</label>
            <input type="range" id="graph-physics-repulsion" class="graph-physics-slider" min="200" max="8000" step="100" value="2000">
            <span class="graph-physics-val" id="graph-physics-repulsion-val">2000</span>
          </div>
          <div class="graph-physics-row">
            <label>Link distance</label>
            <input type="range" id="graph-physics-linkdist" class="graph-physics-slider" min="30" max="400" step="10" value="140">
            <span class="graph-physics-val" id="graph-physics-linkdist-val">140</span>
          </div>
          <div class="graph-physics-row">
            <label>Link strength</label>
            <input type="range" id="graph-physics-linkstr" class="graph-physics-slider" min="1" max="30" step="1" value="7">
            <span class="graph-physics-val" id="graph-physics-linkstr-val">0.065</span>
          </div>
          <div class="graph-physics-row">
            <label>Gravity</label>
            <input type="range" id="graph-physics-gravity" class="graph-physics-slider" min="0" max="50" step="1" value="10">
            <span class="graph-physics-val" id="graph-physics-gravity-val">0.010</span>
          </div>
          <button class="graph-scope-btn" id="graph-physics-reset" style="margin-top:4px">↺ Reset defaults</button>
        </div>
      </div>

      <!-- Filter overlay (bottom-left) -->
      <div class="graph-filter-overlay${filterOpen ? ' open' : ''}" id="graph-filter-overlay">
        <div class="graph-filter-overlay-header">
          <span>⚙ Filters</span>
          <button class="graph-filter-close-btn" id="graph-filter-close">✕</button>
        </div>
        <div class="graph-filter-overlay-body">
          <div class="graph-filter-row">
            <label>Color by</label>
            <select id="graph-color-mode">
              <option value="status"${filter.colorMode==='status'?' selected':''}>Status</option>
              <option value="type"${filter.colorMode==='type'?' selected':''}>Node type</option>
              <option value="tag"${filter.colorMode==='tag'?' selected':''}>Tags (auto)</option>
            </select>
          </div>
          <button class="graph-dep-mode-btn${filter.depMode ? ' active' : ''}" id="graph-dep-mode-btn">
            <span>Dependency Graph</span>
            <strong>${filter.depMode ? 'On' : 'Off'}</strong>
          </button>
          <div class="graph-filter-note">${depRels.length} dep/block edges · ${criticalPath.size} critical-path nodes</div>
          <div class="graph-filter-row">
            <label>Show</label>
            <select id="graph-filter-kind">
              ${[['all','All nodes'],['items','Items only'],['facets','Metadata only'],['external','External'],['unlinked','Unlinked']]
                .map(([v,l]) => `<option value="${v}"${filter.kind===v?' selected':''}>${l}</option>`).join('')}
            </select>
          </div>
          <div class="graph-filter-row">
            <label>Status</label>
            <select id="graph-filter-status">
              ${[['','All statuses'],['open','Open'],['in-progress','In Progress'],['blocked','Blocked'],['draft','Draft'],['closed','Closed']]
                .map(([v,l]) => `<option value="${v}"${filter.statusFilter===v?' selected':''}>${l}</option>`).join('')}
            </select>
          </div>
          <div class="graph-filter-row">
            <label>Relation</label>
            <select id="graph-filter-rel">
              <option value="all">All types</option>
              ${relOptions.map((r) => `<option value="${escHtml(r)}"${filter.rel===r?' selected':''}>${escHtml(r)}</option>`).join('')}
            </select>
          </div>
          <div class="graph-filter-row">
            <label>Direction</label>
            <select id="graph-filter-direction" ${selectedNodeId ? '' : 'disabled'}>
              ${[['all','Any direction'],['connected','All connected'],['outgoing','Outgoing →'],['incoming','← Incoming']]
                .map(([v,l]) => `<option value="${v}"${filter.direction===v?' selected':''}>${l}</option>`).join('')}
            </select>
          </div>
          <div class="graph-filter-row graph-filter-row-depth">
            <label>Depth <span id="graph-depth-label" class="graph-depth-val">${filter.depth}</span></label>
            <input type="range" id="graph-filter-depth" class="graph-depth-slider"
              min="1" max="5" step="1" value="${filter.depth}"
              ${selectedNodeId && filter.scope==='focus' ? '' : 'disabled'}>
          </div>
          <button class="graph-scope-btn" id="graph-scope-btn">
            ${filter.scope === 'focus' ? '⊙ Show All Nodes' : '⊕ Focus on Selected'}
          </button>
          ${errText ? `<div style="margin-top:8px;font-size:11px;color:var(--pm-stamp);line-height:1.4">⚠ ${escHtml(errText)}</div>` : ''}
        </div>
      </div>

      <!-- Legend HUD (bottom-center) -->
      <div class="graph-legend-hud" id="graph-legend-hud">
        <span><i class="legend-dot legend-item"></i>Item</span>
        <span><i class="legend-dot legend-facet"></i>Metadata</span>
        <span><i class="legend-dot legend-external"></i>External</span>
        <span class="legend-sep">·</span>
        <span><i class="legend-dot" style="background:var(--pm-carbon)"></i>open</span>
        <span><i class="legend-dot" style="background:var(--pm-canary)"></i>in-progress</span>
        <span><i class="legend-dot" style="background:var(--pm-rose)"></i>blocked</span>
        <span><i class="legend-dot" style="background:var(--pm-stamp)"></i>closed</span>
        <span><i class="legend-dot" style="background:var(--pm-graphite)"></i>draft</span>
        <span class="legend-sep">·</span>
        <span style="color:var(--pm-graphite);font-size:10px">↑↓ nodes · Tab controls · F fit · Space reflow · Esc deselect</span>
      </div>

      <!-- Info drawer (right side) -->
      <div class="graph-info-drawer${infoDrawerOpen ? ' open' : ''}" id="graph-info-drawer">
        <div class="graph-info-drawer-header">
          <span class="graph-info-drawer-title">Graph Analysis</span>
          <button class="graph-hud-btn" id="graph-info-close" style="height:26px;padding:3px 8px;font-size:12px">✕</button>
        </div>
        <div class="graph-info-drawer-body" id="graph-info-panel">
          ${renderInfoPanel(data)}
        </div>
      </div>

      <!-- Relationship drawer (bottom) -->
      <div class="graph-rel-drawer${relDrawerOpen ? ' open' : ''}" id="graph-rel-drawer">
        <div class="graph-rel-drawer-header">
          <span>Relationships (${visRels.length})</span>
          <button class="graph-filter-close-btn" id="graph-rel-close">✕</button>
        </div>
        <div class="graph-rel-drawer-body">
          <div id="graph-rel-list">${renderRelList(data)}</div>
        </div>
      </div>

    </div>`;
}

// ── Canvas init / update ──────────────────────────────────────

/** Fetches the full item record for the selected item-lane node and re-renders the info panel with its description; clears the cached item for non-item nodes or on failure. */
async function fetchAndUpdateSelectedItem(nodeId: string): Promise<void> {
  if (!state.currentProject || !nodeId) return;
  // Only fetch for item-lane nodes (not facets)
  const graph = currentGraph?.graph || {};
  const node = (graph.nodes || []).find((n) => n.id === nodeId);
  if (!node || !isItemNode(node)) {
    selectedItemCache = null;
    return;
  }
  try {
    const result = await api('GET', `/projects/${state.currentProject.id}/pm/get/${encodeURIComponent(nodeId)}`) as Record<string, unknown>;
    selectedItemCache = result.item as Record<string, unknown> ?? result ?? null;
    // Re-render panel with the full item
    if (currentGraph) {
      const panel = document.getElementById('graph-info-panel');
      if (panel) panel.innerHTML = renderInfoPanel(currentGraph, selectedItemCache ?? undefined);
      bindInfoPanelEvents();
    }
  } catch {
    selectedItemCache = null;
  }
}

/** Pushes the current filters and selection onto the canvas and, when searching with no node selected, jumps the camera to the first matching node. */
function syncCanvas(): void {
  if (!canvasRef.current || !currentGraph) return;
  const graph   = currentGraph.graph || {};
  const { nodes: visNodes } = visibleGraph(graph);
  const visIds  = new Set(visNodes.map((n) => n.id));
  const useAll  = filter.kind === 'all' && !filter.query && filter.scope === 'all';

  canvasRef.current.setFilter({
    visibleNodeIds:    useAll ? null : visIds,
    selectedId:        selectedNodeId || null,
    query:             filter.query,
    highlightRelTypes: filter.rel !== 'all' ? new Set([filter.rel]) : new Set(),
    colorMode:         filter.colorMode,
    colorTag:          '',
    criticalPathIds:   filter.depMode ? criticalPath : new Set(),
  });

  if (filter.query && !selectedNodeId) {
    const q     = filter.query.toLowerCase();
    const match = visNodes.find(
      (n) => nodeTitle(n).toLowerCase().includes(q) || n.id.toLowerCase().includes(q),
    );
    if (match) canvasRef.current.jumpToNode(match.id);
  }
}

/** Creates the GraphCanvas instance for the current graph, wires its selection, open, and context-menu callbacks, computes the critical path, loads the data, and applies the initial filter. */
function initCanvas(): void {
  const host = document.getElementById('graph-canvas-host') as HTMLElement | null;
  if (!host || !currentGraph) return;

  canvasRef.current?.destroy();
  canvasRef.current = null;

  const graph = currentGraph.graph || {};
  const nodes = graph.nodes || [];
  const rels  = graph.relationships || [];
  criticalPath = computeCriticalPath(rels);

  canvasRef.current = new GraphCanvas(host, {
    layout: filter.layout,
    edgeBundling: filter.edgeBundling,
    onSelectNode(id) {
      selectedNodeId = id || '';
      filter = { ...filter, direction: 'all' };
      updateInfoPanel();
      syncCanvas();
      updateFilterToolbarState();
      // Auto-open info drawer when node selected
      if (id && !infoDrawerOpen) {
        infoDrawerOpen = true;
        document.getElementById('graph-info-drawer')?.classList.add('open');
        document.getElementById('graph-info-toggle')?.classList.add('active');
      }
      if (id) void fetchAndUpdateSelectedItem(id);
      else selectedItemCache = null;
    },
    onOpenNode(id) {
      browserWindow().__app?.openItemDetail(id);
    },
    onContextMenu(id, x, y) { showCtxMenu(id, x, y); },
    covered() {
      const area = host.getBoundingClientRect();
      const top = document.querySelector('.graph-hud-top')?.getBoundingClientRect().bottom ?? area.top;
      const bottom = document.getElementById('graph-legend-hud')?.getBoundingClientRect().top || area.bottom;
      return { top: Math.max(0, top - area.top), bottom: Math.max(0, area.bottom - bottom) };
    },
  });

  canvasRef.current.setData(toCanvasNodes(nodes, rels), toCanvasEdges(rels));
  syncCanvas();
}

// ── Panel / drawer updates ────────────────────────────────────

/** Re-renders the info panel and relationship list into the DOM from the current graph (and cached selected item) and re-binds their event handlers. */
function updateInfoPanel(): void {
  if (!currentGraph) return;
  const panel = document.getElementById('graph-info-panel');
  if (panel) panel.innerHTML = renderInfoPanel(currentGraph, selectedItemCache ?? undefined);
  const relList = document.getElementById('graph-rel-list');
  if (relList) relList.innerHTML = renderRelList(currentGraph);
  bindInfoPanelEvents();
}

/** Synchronizes the filter toolbar DOM (direction select enabled state, depth slider and label, scope button text, and preset active states) with the current selection and filter. */
function updateFilterToolbarState(): void {
  const dirSel    = document.getElementById('graph-filter-direction') as HTMLSelectElement | null;
  const depthSldr = document.getElementById('graph-filter-depth') as HTMLInputElement | null;
  const depthLbl  = document.getElementById('graph-depth-label');
  const scopeBtn  = document.getElementById('graph-scope-btn');
  if (dirSel)    dirSel.disabled    = !selectedNodeId;
  if (depthSldr) { depthSldr.disabled = !(selectedNodeId && filter.scope === 'focus'); depthSldr.value = filter.depth; }
  if (depthLbl)  depthLbl.textContent = filter.depth;
  if (scopeBtn)  scopeBtn.textContent = filter.scope === 'focus' ? '⊙ Show All Nodes' : '⊕ Focus on Selected';
  document.querySelectorAll<HTMLButtonElement>('[data-graph-preset]').forEach((presetBtn) => {
    presetBtn.classList.toggle('active', graphPresetActive(presetBtn.dataset.graphPreset || ''));
  });
}

// ── Legend update ─────────────────────────────────────────────

const TYPE_COLORS_MAP: Record<string, string> = {
  task:'var(--pm-carbon)', feature:'var(--pm-stamp)', epic:'var(--pm-carbon)', bug:'var(--pm-graphite)',
  milestone:'var(--pm-stamp)', story:'var(--pm-carbon)', chore:'var(--pm-graphite)', release:'var(--pm-stamp)',
};

/** Computes a tag-to-color map by ranking tags by how often they appear across the nodes and assigning each of the most frequent ones a palette color. */
function computeTagColorMap(nodes: GraphNode[]): Map<string, string> {
  const freq = new Map<string, number>();
  for (const n of nodes) {
    const tags = Array.isArray(n.properties?.tags) ? (n.properties.tags as unknown[]).map(String) : [];
    for (const t of tags) freq.set(t, (freq.get(t) ?? 0) + 1);
  }
  return tagColorMapFromFreq(freq);
}

/** Rebuilds the legend HUD HTML to match the current color mode (status, type, or tag) or dependency mode, including clickable tag chips when coloring by tag. */
function updateLegend(): void {
  const legend = document.getElementById('graph-legend-hud');
  if (!legend) return;
  const nodes = currentGraph?.graph?.nodes ?? [];

  if (filter.colorMode === 'type') {
    const typeCounts = countNodeTypes(nodes.filter(isItemNode));
    const shown = Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
    legend.innerHTML = `
      <span><i class="legend-dot legend-facet"></i>Metadata</span>
      <span><i class="legend-dot legend-external"></i>External</span>
      <span class="legend-sep">·</span>
      ${shown.map(([t]) => {
        const c = TYPE_COLORS_MAP[t.toLowerCase()] ?? 'var(--pm-graphite)';
        return `<span><i class="legend-dot" style="background:${c};box-shadow:none"></i>${escHtml(t)}</span>`;
      }).join('')}
    `;
  } else if (filter.colorMode === 'tag') {
    const tagMap = computeTagColorMap(nodes);
    legend.innerHTML = `
      <span><i class="legend-dot legend-facet"></i>Metadata</span>
      <span><i class="legend-dot legend-external"></i>External</span>
      <span class="legend-sep">·</span>
      ${[...tagMap.entries()].slice(0, 6).map(([t, c]) =>
        `<button class="legend-tag-btn" data-legend-tag="${escHtml(t)}" style="border-color:var(--pm-rule);color:${c}"><i class="legend-dot" style="background:${c};box-shadow:none;flex-shrink:0"></i>#${escHtml(t)}</button>`
      ).join('')}
      ${tagMap.size === 0 ? '<span style="color:var(--app-text-muted);font-size:11px">No tags</span>' : ''}
    `;
    // Bind tag filter clicks
    legend.querySelectorAll<HTMLButtonElement>('[data-legend-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.legendTag || '';
        const isActive = filter.query === tag;
        filter = { ...filter, query: isActive ? '' : tag };
        const inp = document.getElementById('graph-filter-query') as HTMLInputElement | null;
        if (inp) inp.value = filter.query;
        syncCanvas();
        updateInfoPanel();
        legend.querySelectorAll<HTMLButtonElement>('[data-legend-tag]').forEach((b) => {
          b.classList.toggle('active', !isActive && b.dataset.legendTag === tag);
        });
      });
    });
  } else if (filter.depMode) {
    legend.innerHTML = `
      <span><i class="legend-dot legend-item"></i>Item</span>
      <span class="legend-sep">·</span>
      <span><i class="legend-line" style="background:var(--pm-stamp)"></i>depends on</span>
      <span><i class="legend-line" style="background:var(--pm-graphite)"></i>blocked by</span>
      <span><i class="legend-line" style="background:var(--pm-stamp)"></i>parent / child</span>
      <span><i class="legend-line" style="background:var(--pm-graphite)"></i>related</span>
      <span class="legend-sep">·</span>
      <span><i class="legend-dot" style="background:var(--pm-stamp);box-shadow:none"></i>critical path</span>
    `;
  } else {
    legend.innerHTML = `
      <span><i class="legend-dot legend-item"></i>Item</span>
      <span><i class="legend-dot legend-facet"></i>Metadata</span>
      <span><i class="legend-dot legend-external"></i>External</span>
      <span class="legend-sep">·</span>
      <span><i class="legend-dot" style="background:var(--pm-carbon)"></i>open</span>
      <span><i class="legend-dot" style="background:var(--pm-canary)"></i>in-progress</span>
      <span><i class="legend-dot" style="background:var(--pm-rose)"></i>blocked</span>
      <span><i class="legend-dot" style="background:var(--pm-stamp)"></i>closed</span>
      <span><i class="legend-dot" style="background:var(--pm-graphite)"></i>draft</span>
    `;
  }
}

// ── Event bindings ────────────────────────────────────────────

/** Binds click handlers for the info-panel controls (open and clear the selected item, add and remove dependency) and for neighbor, tag, and relationship rows so they update the selection and canvas. */
function bindInfoPanelEvents(): void {
  document.getElementById('graph-open-selected')?.addEventListener('click', () => {
    if (selectedNodeId) browserWindow().__app?.openItemDetail(selectedNodeId);
  });
  document.getElementById('graph-clear-selected')?.addEventListener('click', () => {
    selectedNodeId = '';
    filter = { ...filter, scope: 'all', direction: 'all' };
    canvasRef.current?.setSelected(null);
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
    pushGraphState();
  });

  // Add dependency button
  document.getElementById('graph-add-dep-btn')?.addEventListener('click', () => {
    showAddDependencyModal();
  });

  // Remove Dependency button
  document.getElementById('graph-remove-dep-btn')?.addEventListener('click', () => {
    showRemoveDependencyModal();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-graph-node-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedNodeId = btn.dataset.graphNodeId || '';
      canvasRef.current?.setSelected(selectedNodeId || null);
      updateInfoPanel();
      syncCanvas();
      updateFilterToolbarState();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-graph-query]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filter = { ...filter, query: btn.dataset.graphQuery || '' };
      const inp = document.getElementById('graph-filter-query') as HTMLInputElement | null;
      if (inp) inp.value = filter.query;
      updateInfoPanel();
      syncCanvas();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-graph-from-id][data-graph-to-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const toId = btn.dataset.graphToId || '';
      selectedNodeId = toId;
      canvasRef.current?.setSelected(toId);
      updateInfoPanel();
      syncCanvas();
      updateFilterToolbarState();
    });
  });
}

/** Binds all HUD control handlers for the graph view: back/refresh/sync/fit buttons, presets, physics toggles and sliders, filter selects, search input, drawer toggles, color mode, and global keyboard shortcuts. */
function bindHudEvents(): void {
  // Back button
  document.getElementById('graph-back-btn')?.addEventListener('click', () => {
    removeCtxMenu();
    // Remove graph keyboard handler
    const kh = browserWindow().__graphKeyHandler;
    if (kh) { document.removeEventListener('keydown', kh); delete browserWindow().__graphKeyHandler; }
    browserWindow().__app?.showView('items');
  });

  const runGraphSync = async (): Promise<void> => {
    if (!state.currentProject || !currentGraph?.canProvision || graphSyncInFlight) return;
    const syncBtn = document.getElementById('graph-sync-btn') as HTMLButtonElement | null;
    setGraphSyncInFlight(true);
    if (syncBtn) {
      syncBtn.disabled = true;
      syncBtn.textContent = 'Syncing…';
    }
    try {
      await api('POST', `/projects/${state.currentProject.id}/pm/graph/sync`);
      toast('Graph sync completed', 'success');
      await renderGraphView();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setGraphSyncInFlight(false);
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.textContent = '⧉ Sync';
      }
    }
  };

  // Refresh
  document.getElementById('graph-refresh')?.addEventListener('click', () => {
    canvasRef.current?.destroy();
    canvasRef.current = null;
    void renderGraphView();
  });

  document.getElementById('graph-sync-btn')?.addEventListener('click', () => {
    void runGraphSync();
  });

  document.getElementById('graph-provision-btn')?.addEventListener('click', async (event) => {
    if (!state.currentProject || !currentGraph?.canProvision) return;
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    button.textContent = 'Enabling…';
    try {
      await api('POST', `/projects/${state.currentProject.id}/pm/graph/provision`);
      toast('pm-graph enabled', 'success');
      await renderGraphView();
    } catch (err: unknown) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      button.disabled = false;
      button.textContent = 'Enable pm-graph';
    }
  });

  // Fit view
  document.getElementById('graph-fit-btn')?.addEventListener('click', () => canvasRef.current?.fitView());

  document.querySelectorAll<HTMLButtonElement>('[data-graph-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.graphPreset || 'knowledge';
      if (preset === 'knowledge') {
        filter = { ...filter, depMode: false, kind: 'items', rel: 'all', scope: 'all', direction: 'all', colorMode: 'status' };
      } else if (preset === 'dependency') {
        filter = { ...filter, depMode: true, kind: 'items', rel: 'all', scope: 'all', direction: 'all', layout: 'hierarchical' };
        canvasRef.current?.setLayout('hierarchical');
      } else if (preset === 'unlinked') {
        filter = { ...filter, depMode: false, kind: 'unlinked', rel: 'all', scope: 'all', direction: 'all' };
      } else if (preset === 'metadata') {
        filter = { ...filter, depMode: false, kind: 'all', rel: 'all', scope: 'all', direction: 'all', colorMode: 'type' };
      } else if (preset === 'critical') {
        const nextSelected = selectedNodeId || [...criticalPath][0] || '';
        selectedNodeId = nextSelected;
        filter = { ...filter, depMode: true, kind: 'items', rel: 'all', scope: nextSelected ? 'focus' : 'all', depth: '2', direction: 'connected', layout: 'hierarchical' };
        canvasRef.current?.setLayout('hierarchical');
        canvasRef.current?.setSelected(nextSelected || null);
      } else if (preset === 'tags') {
        filter = { ...filter, depMode: false, kind: 'all', rel: 'all', scope: 'all', direction: 'all', colorMode: 'tag', layout: 'force' };
        canvasRef.current?.setLayout('force');
      }
      updateInfoPanel();
      syncCanvas();
      updateFilterToolbarState();
      updateLegend();
      // Sync color-mode select to reflect new colorMode (for Filters panel)
      const colorSel = document.getElementById('graph-color-mode') as HTMLSelectElement | null;
      if (colorSel) colorSel.value = filter.colorMode;
      // Fit and reheat after preset switch so the new layout settles cleanly
      setTimeout(() => { canvasRef.current?.reheat(); canvasRef.current?.fitView(); }, 80);
      document.querySelectorAll<HTMLButtonElement>('[data-graph-preset]').forEach((presetBtn) => {
        presetBtn.classList.toggle('active', graphPresetActive(presetBtn.dataset.graphPreset || ''));
      });
      pushGraphState();
    });
  });

  // Physics toggle
  document.getElementById('graph-physics-btn')?.addEventListener('click', (e) => {
    canvasRef.current?.togglePhysics();
    physicsLabel = 'Reflow';
    (e.target as HTMLButtonElement).textContent = physicsLabel;
  });

  // Export PNG
  document.getElementById('graph-export-png')?.addEventListener('click', () => {
    canvasRef.current?.exportPng();
  });

  // Layout selector
  document.getElementById('graph-layout-select')?.addEventListener('change', (e) => {
    const layout = (e.target as HTMLSelectElement).value as LayoutMode;
    filter = { ...filter, layout };
    canvasRef.current?.setLayout(layout);
    pushGraphState();
  });

  // Edge bundling toggle
  document.getElementById('graph-bundle-btn')?.addEventListener('click', () => {
    filter = { ...filter, edgeBundling: !filter.edgeBundling };
    canvasRef.current?.setEdgeBundling(filter.edgeBundling);
    document.getElementById('graph-bundle-btn')?.classList.toggle('active', filter.edgeBundling);
  });

  // Filter toggle
  document.getElementById('graph-filter-toggle')?.addEventListener('click', () => {
    filterOpen = !filterOpen;
    document.getElementById('graph-filter-overlay')?.classList.toggle('open', filterOpen);
    document.getElementById('graph-filter-toggle')?.classList.toggle('active', filterOpen);
  });
  document.getElementById('graph-filter-close')?.addEventListener('click', () => {
    filterOpen = false;
    document.getElementById('graph-filter-overlay')?.classList.remove('open');
    document.getElementById('graph-filter-toggle')?.classList.remove('active');
  });

  // Info drawer toggle
  document.getElementById('graph-info-toggle')?.addEventListener('click', () => {
    infoDrawerOpen = !infoDrawerOpen;
    document.getElementById('graph-info-drawer')?.classList.toggle('open', infoDrawerOpen);
    document.getElementById('graph-info-toggle')?.classList.toggle('active', infoDrawerOpen);
  });
  document.getElementById('graph-info-close')?.addEventListener('click', () => {
    infoDrawerOpen = false;
    document.getElementById('graph-info-drawer')?.classList.remove('open');
    document.getElementById('graph-info-toggle')?.classList.remove('active');
  });

  // Rel drawer toggle
  document.getElementById('graph-rel-toggle')?.addEventListener('click', () => {
    relDrawerOpen = !relDrawerOpen;
    document.getElementById('graph-rel-drawer')?.classList.toggle('open', relDrawerOpen);
    document.getElementById('graph-rel-toggle')?.classList.toggle('active', relDrawerOpen);
  });
  document.getElementById('graph-rel-close')?.addEventListener('click', () => {
    relDrawerOpen = false;
    document.getElementById('graph-rel-drawer')?.classList.remove('open');
    document.getElementById('graph-rel-toggle')?.classList.remove('active');
  });

  // Scope (focus) button
  document.getElementById('graph-scope-btn')?.addEventListener('click', () => {
    filter = { ...filter, scope: filter.scope === 'focus' ? 'all' : 'focus' };
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
  });

  // Filter selects
  const onFilterChange = (id: string, key: keyof GraphFilter, getValue: (el: HTMLElement) => string) => {
    document.getElementById(id)?.addEventListener('change', (e) => {
      const val = getValue(e.target as HTMLElement) as GraphFilter[typeof key];
      filter = { ...filter, [key]: val };
      if (key === 'rel') {
        canvasRef.current?.setFilter({ highlightRelTypes: val !== 'all' ? new Set([val as string]) : new Set() });
      }
      updateInfoPanel();
      syncCanvas();
      updateFilterToolbarState();
    });
  };

  onFilterChange('graph-filter-kind',      'kind',         (el) => (el as HTMLSelectElement).value);
  onFilterChange('graph-filter-rel',       'rel',          (el) => (el as HTMLSelectElement).value);
  onFilterChange('graph-filter-direction', 'direction',    (el) => (el as HTMLSelectElement).value);
  onFilterChange('graph-filter-status',    'statusFilter', (el) => (el as HTMLSelectElement).value);

  // Depth slider (range input, not select)
  const depthSlider = document.getElementById('graph-filter-depth') as HTMLInputElement | null;
  const depthLabel  = document.getElementById('graph-depth-label');
  depthSlider?.addEventListener('input', () => {
    filter = { ...filter, depth: depthSlider.value };
    if (depthLabel) depthLabel.textContent = depthSlider.value;
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
    pushGraphState();
  });

  // All filter changes push URL state
  document.querySelectorAll('#graph-filter-overlay select').forEach((sel) => {
    sel.addEventListener('change', () => pushGraphState());
  });

  // Physics panel toggle
  document.getElementById('graph-physics-panel-toggle')?.addEventListener('click', () => {
    physicsOpen = !physicsOpen;
    document.getElementById('graph-physics-panel')?.classList.toggle('open', physicsOpen);
    document.getElementById('graph-physics-panel-toggle')?.classList.toggle('active', physicsOpen);
    if (physicsOpen && canvasRef.current) {
      const params = canvasRef.current.getPhysicsParams();
      const { rep: repEl, linkDist: ldEl, linkStr: lsEl, gravity: gEl } = getPhysicsInputs();
      if (repEl) { repEl.value = String(params.repulsion); }
      if (ldEl)  { ldEl.value  = String(params.linkDistance); }
      if (lsEl)  { lsEl.value  = String(Math.round(params.linkStrength * 100)); }
      if (gEl)   { gEl.value   = String(Math.round(params.centerForce * 1000)); }
    }
  });
  document.getElementById('graph-physics-close')?.addEventListener('click', () => {
    physicsOpen = false;
    document.getElementById('graph-physics-panel')?.classList.remove('open');
    document.getElementById('graph-physics-panel-toggle')?.classList.remove('active');
  });

  const bindPhysicsSlider = (id: string, valId: string, key: 'repulsion' | 'linkDistance' | 'centerForce' | 'linkStrength', scale: number, decimals: number) => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    const valEl = document.getElementById(valId);
    el?.addEventListener('input', () => {
      const raw = parseFloat(el.value) / scale;
      if (valEl) valEl.textContent = decimals > 0 ? raw.toFixed(decimals) : String(Math.round(raw * scale));
      canvasRef.current?.setPhysicsParams({ [key]: raw });
    });
  };
  bindPhysicsSlider('graph-physics-repulsion', 'graph-physics-repulsion-val', 'repulsion',   1,    0);
  bindPhysicsSlider('graph-physics-linkdist',  'graph-physics-linkdist-val',  'linkDistance',1,    0);
  bindPhysicsSlider('graph-physics-linkstr',   'graph-physics-linkstr-val',   'linkStrength', 100, 3);
  bindPhysicsSlider('graph-physics-gravity',   'graph-physics-gravity-val',   'centerForce',  1000, 3);

  document.getElementById('graph-physics-reset')?.addEventListener('click', () => {
    canvasRef.current?.setPhysicsParams({ repulsion: 2000, linkDistance: 140, linkStrength: 0.065, centerForce: 0.010 });
    const { rep: repEl, linkDist: ldEl, linkStr: lsEl, gravity: gEl } = getPhysicsInputs();
    if (repEl) repEl.value = '2000';
    if (ldEl)  ldEl.value  = '140';
    if (lsEl)  lsEl.value  = '7';
    if (gEl)   gEl.value   = '10';
    const repValEl = document.getElementById('graph-physics-repulsion-val');
    const ldValEl  = document.getElementById('graph-physics-linkdist-val');
    const lsValEl  = document.getElementById('graph-physics-linkstr-val');
    const gValEl   = document.getElementById('graph-physics-gravity-val');
    if (repValEl) repValEl.textContent = '2000';
    if (ldValEl)  ldValEl.textContent  = '140';
    if (lsValEl)  lsValEl.textContent  = '0.065';
    if (gValEl)   gValEl.textContent   = '0.010';
  });

  document.getElementById('graph-dep-mode-btn')?.addEventListener('click', () => {
    filter = {
      ...filter,
      depMode: !filter.depMode,
      rel: filter.depMode ? filter.rel : 'all',
      kind: filter.depMode ? filter.kind : 'items',
    };
    updateInfoPanel();
    syncCanvas();
    updateFilterToolbarState();
    updateLegend();
    const btn = document.getElementById('graph-dep-mode-btn');
    btn?.classList.toggle('active', filter.depMode);
    const strong = btn?.querySelector('strong');
    if (strong) strong.textContent = filter.depMode ? 'On' : 'Off';
  });

  document.getElementById('graph-color-mode')?.addEventListener('change', (e) => {
    filter = { ...filter, colorMode: (e.target as HTMLSelectElement).value as GraphFilter['colorMode'] };
    syncCanvas();
    updateLegend();
    // If switching to tag mode, reheat so clustering force takes effect
    if (filter.colorMode === 'tag') canvasRef.current?.reheat();
    // Sync preset buttons
    document.querySelectorAll<HTMLButtonElement>('[data-graph-preset]').forEach((b) => {
      b.classList.toggle('active', graphPresetActive(b.dataset.graphPreset || ''));
    });
    pushGraphState();
  });

  // Search input
  const queryInput = document.getElementById('graph-filter-query') as HTMLInputElement | null;
  queryInput?.addEventListener('input', (e) => {
    filter = { ...filter, query: (e.target as HTMLInputElement).value };
    updateInfoPanel();
    syncCanvas();
  });

  // Global keyboard shortcuts for the graph view
  const graphKeyHandler = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('button,a,[role="button"],summary') || !target.closest('#content-graph')) return;
    const tag = target.tagName.toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

    if (e.code === 'Space' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      canvasRef.current?.togglePhysics();
      physicsLabel = 'Reflow';
      const physBtn = document.getElementById('graph-physics-btn');
      if (physBtn) physBtn.textContent = physicsLabel;
    }
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      canvasRef.current?.fitView();
    }
    if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      canvasRef.current?.destroy();
      canvasRef.current = null;
      void renderGraphView();
    }
    if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      void runGraphSync();
    }
    if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      infoDrawerOpen = !infoDrawerOpen;
      document.getElementById('graph-info-drawer')?.classList.toggle('open', infoDrawerOpen);
      document.getElementById('graph-info-toggle')?.classList.toggle('active', infoDrawerOpen);
    }
    if ((e.key === 'g' || e.key === 'G') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      filterOpen = !filterOpen;
      document.getElementById('graph-filter-overlay')?.classList.toggle('open', filterOpen);
      document.getElementById('graph-filter-toggle')?.classList.toggle('active', filterOpen);
    }
    if ((e.key === 'f' || e.key === 'F') && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      queryInput?.focus();
    }
  };
  document.addEventListener('keydown', graphKeyHandler);
  // Store for cleanup on graph exit
  browserWindow().__graphKeyHandler = graphKeyHandler;
}

// ── URL routing (pushState) ─────────────────────────────────

/** Serializes the current selection and filter into URL query parameters and replaces the browser history entry so the view can be restored or shared. */
function pushGraphState(): void {
  if (!state.currentProject) return;
  const params = new URLSearchParams();
  params.set('project', state.currentProject.id);
  params.set('graph', '1');
  if (selectedNodeId) params.set('node', selectedNodeId);
  if (filter.scope === 'focus') params.set('scope', 'focus');
  if (filter.kind !== 'all') params.set('kind', filter.kind);
  if (filter.colorMode !== 'status') params.set('color', filter.colorMode);
  if (filter.depMode) params.set('dep', '1');
  if (filter.layout !== 'force') params.set('layout', filter.layout);
  const qs = params.toString();
  const url = qs ? `?${qs}` : window.location.pathname;
  history.replaceState(null, '', url);
}

let urlStateRestored = false;

/** Reads graph view parameters from the current URL query string and applies them to the selection and filter, marking state as restored. */
function restoreGraphState(): void {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('graph')) return;
  urlStateRestored = true;
  if (params.has('node')) selectedNodeId = params.get('node') || '';
  if (params.has('scope')) filter = { ...filter, scope: params.get('scope') as 'focus' | 'all' };
  if (params.has('kind')) filter = { ...filter, kind: (params.get('kind') || 'all') as GraphFilter['kind'] };
  if (params.has('color')) filter = { ...filter, colorMode: (params.get('color') || 'status') as GraphFilter['colorMode'] };
  if (params.has('dep')) filter = { ...filter, depMode: params.get('dep') === '1' };
  if (params.has('layout')) filter = { ...filter, layout: (params.get('layout') || 'force') as LayoutMode };
}

// ── Dependency editing modals ────────────────────────────────

/** Shows the add-dependency modal listing item nodes as source and target selects plus a relationship type, and POSTs the new dependency then refreshes the graph on submit. */
function showAddDependencyModal(): void {
  if (!state.currentProject || !currentGraph) return;
  const graph = currentGraph.graph || {};
  const nodes = (graph.nodes || []).filter(isItemNode);
  const options = nodes.map((n) => `<option value="${escHtml(n.id)}">${escHtml(nodeTitle(n))} (${escHtml(n.id)})</option>`).join('');

  const html = `
    <div class="modal-backdrop" id="graph-add-dep-modal" style="display:flex" data-umami-block>
      <div class="modal" style="max-width:440px">
        <div class="modal-header">
          <div class="modal-title">Add dependency</div>
          <button class="modal-close" onclick="window.__app.hideModal('graph-add-dep-modal')">✕</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">Source item</label>
            <select class="form-select" id="graph-dep-from">${options}</select>
          </div>
          <div class="form-group">
            <label class="form-label">Depends on (target)</label>
            <select class="form-select" id="graph-dep-to">${options}</select>
          </div>
          <div class="form-group">
            <label class="form-label">Relationship type</label>
            <select class="form-select" id="graph-dep-type">
              <option value="blocked_by">Blocked by / depends on</option>
              <option value="blocks">Blocks</option>
              <option value="parent">Parent</option>
              <option value="child">Child</option>
              <option value="related">Related</option>
            </select>
          </div>
          <div id="graph-dep-error" class="form-error" style="display:none"></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-ghost" onclick="window.__app.hideModal('graph-add-dep-modal')">Cancel</button>
          <button class="btn btn-primary" id="graph-dep-submit">Add</button>
        </div>
      </div>
    </div>`;

  document.body.insertAdjacentHTML('beforeend', html);
  showModal('graph-add-dep-modal');

  if (selectedNodeId) {
    const fromSel = document.getElementById('graph-dep-from') as HTMLSelectElement | null;
    if (fromSel) fromSel.value = selectedNodeId;
  }

  document.getElementById('graph-dep-submit')?.addEventListener('click', async () => {
    const fromId = (document.getElementById('graph-dep-from') as HTMLSelectElement)?.value;
    const toId = (document.getElementById('graph-dep-to') as HTMLSelectElement)?.value;
    const relType = (document.getElementById('graph-dep-type') as HTMLSelectElement)?.value;
    const errEl = document.getElementById('graph-dep-error');

    if (!fromId || !toId || fromId === toId) {
      if (errEl) { errEl.textContent = 'Select two different items.'; errEl.style.display = ''; }
      return;
    }

    try {
      await api('POST', `/projects/${state.currentProject!.id}/pm/deps/${fromId}`, { targetId: toId, rel: relType });
      await refreshGraphAfterDialog('graph-add-dep-modal');
    } catch (err: unknown) {
      displayFormError(errEl, err);
    }
  });
}

/** Shows the remove-dependency modal listing existing dependency relationships and DELETEs the chosen one on submit, then refreshes the graph. */
function showRemoveDependencyModal(): void {
  if (!state.currentProject || !currentGraph) return;
  const graph = currentGraph.graph || {};
  const rels = graph.relationships || [];
  const depRels = rels.filter(isDependencyRel);

  const options = depRels.map((r, i) => {
    const nodes = graph.nodes || [];
    const from = nodes.find((n) => n.id === r.from);
    const to = nodes.find((n) => n.id === r.to);
    return `<option value="${i}">${escHtml(dependencyLabel(r))}: ${escHtml(nodeTitle(from || { id: r.from }))} → ${escHtml(nodeTitle(to || { id: r.to }))}</option>`;
  }).join('');

  if (!depRels.length) {
    browserWindow().__app?.toast('No dependencies to remove', 'info');
    return;
  }

  const html = `
    <div class="modal-backdrop" id="graph-remove-dep-modal" style="display:flex" data-umami-block>
      <div class="modal" style="max-width:440px">
        <div class="modal-header">
          <div class="modal-title">Remove Dependency</div>
          <button class="modal-close" onclick="window.__app.hideModal('graph-remove-dep-modal')">✕</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">Select dependency to remove</label>
            <select class="form-select" id="graph-remove-dep-select" size="8" style="min-height:140px">${options}</select>
          </div>
          <div id="graph-remove-dep-error" class="form-error" style="display:none"></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-ghost" onclick="window.__app.hideModal('graph-remove-dep-modal')">Cancel</button>
          <button class="btn btn-danger" id="graph-remove-dep-submit">Remove</button>
        </div>
      </div>
    </div>`;

  document.body.insertAdjacentHTML('beforeend', html);
  showModal('graph-remove-dep-modal');

  document.getElementById('graph-remove-dep-submit')?.addEventListener('click', async () => {
    const selIdx = parseInt((document.getElementById('graph-remove-dep-select') as HTMLSelectElement)?.value ?? '-1', 10);
    const errEl = document.getElementById('graph-remove-dep-error');
    const rel = depRels[selIdx];

    if (!rel) {
      if (errEl) { errEl.textContent = 'Select a dependency.'; errEl.style.display = ''; }
      return;
    }

    try {
      await api('DELETE', `/projects/${state.currentProject!.id}/pm/deps/${rel.from}`, { targetId: rel.to, rel: rel.type });
      await refreshGraphAfterDialog('graph-remove-dep-modal');
    } catch (err: unknown) {
      displayFormError(errEl, err);
    }
  });
}

// ── Main entry point ──────────────────────────────────────────

/** Renders the full graph view into the `content-graph` element: clears any prior canvas, restores URL state, fetches the project graph, computes the critical path, renders the shell, binds events, and initializes the canvas. */
export async function renderGraphView(): Promise<void> {
  const el = document.getElementById('content-graph');
  if (!el) return;

  if (!state.currentProject) {
    canvasRef.current?.destroy();
    canvasRef.current = null;
    el.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--app-text-muted);font-size:14px">Select a project to view its knowledge graph.</div>';
    return;
  }

  canvasRef.current?.destroy();
  canvasRef.current = null;

  el.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;gap:12px;color:var(--app-text-muted);font-size:13px"><div class="loading-spinner"></div>Loading graph…</div>';

  // Restore state from URL on first load
  restoreGraphState();

  try {
    currentGraph = await api('GET', `/projects/${state.currentProject.id}/pm/graph`) as GraphResponse;
    selectedItemCache = null;
    if (!urlStateRestored) {
      selectedNodeId = '';
      filter = { query: '', kind: 'items', rel: 'all', direction: 'all', scope: 'all', depth: '1', colorMode: 'status', depMode: false, layout: 'force', edgeBundling: false, statusFilter: '' };
    }
    criticalPath = computeCriticalPath(currentGraph.graph?.relationships ?? []);

    el.innerHTML = renderGraphShell(currentGraph);
    bindHudEvents();
    bindInfoPanelEvents();
    initCanvas();

    // Restore selected node after canvas init
    if (selectedNodeId) {
      (canvasRef.current as GraphCanvas | null)?.setSelected(selectedNodeId);
      updateInfoPanel();
      syncCanvas();
      // Auto-open info drawer when node is restored from URL
      if (!infoDrawerOpen) {
        infoDrawerOpen = true;
        document.getElementById('graph-info-drawer')?.classList.add('open');
        document.getElementById('graph-info-toggle')?.classList.add('active');
      }
    }

    pushGraphState();
  } catch (err: unknown) {
    (canvasRef.current as GraphCanvas | null)?.destroy();
    canvasRef.current = null;
    el.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--app-text-muted);font-size:13px">Graph failed to load: ${escHtml(err instanceof Error ? err.message : String(err))}</div>`;
  }
}

/**
 * Lightweight refresh from SSE events — updates graph data in-place
 * without destroying zoom/pan state.
 */
export async function refreshGraphData(): Promise<void> {
  if (!state.currentProject || !canvasRef.current) {
    return renderGraphView();
  }
  try {
    const data = await api('GET', `/projects/${state.currentProject.id}/pm/graph`) as GraphResponse;
    currentGraph = data;
    const graph = data.graph || {};
    const nodes = graph.nodes || [];
    const rels  = graph.relationships || [];
    canvasRef.current.setData(toCanvasNodes(nodes, rels), toCanvasEdges(rels));
    updateInfoPanel();
    syncCanvas();
  } catch {
  // Silently ignore — user can hit Refresh manually
  }
}

// ── Local graph (embedded mini-graph for item detail) ─────────

// Registry of active local graph canvases so they can be cleaned up
const localGraphRegistry = new Map<string, GraphCanvas>();

/** Destroys and unregisters the local mini-graph canvas previously created for the given container id, if any. */
export function destroyLocalGraph(containerId: string): void {
  const existing = localGraphRegistry.get(containerId);
  if (existing) { existing.destroy(); localGraphRegistry.delete(containerId); }
}

/** Renders an embedded mini-graph for a single item showing its neighborhood out to the given depth, with neighbor-node clicks navigating to that item's detail view. */
export async function renderLocalGraph(
  containerId: string,
  nodeId: string,
  depth: number = 2,
): Promise<void> {
  const container = document.getElementById(containerId);
  if (!container || !state.currentProject) return;

  // Cleanup previous instance
  destroyLocalGraph(containerId);
  container.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;gap:8px;color:var(--app-text-muted);font-size:12px"><div class="loading-spinner" style="width:16px;height:16px"></div>Loading…</div>';

  // Use cached graph data if available, otherwise fetch
  let graphData: GraphResponse | null = currentGraph;
  if (!graphData?.graph?.nodes?.length) {
    try {
      graphData = await api('GET', `/projects/${state.currentProject.id}/pm/graph`) as GraphResponse;
    } catch {
      container.innerHTML = '<div style="color:var(--app-text-muted);font-size:12px;padding:8px">Graph unavailable.</div>';
      return;
    }
  }

  const graph  = graphData.graph || {};
  const nodes  = graph.nodes || [];
  const rels   = graph.relationships || [];

  // Get neighborhood
  const neighborIds = expandedNeighborIds(nodeId, rels, depth, 'connected');
  if (neighborIds.size < 2) {
    container.innerHTML = '<div style="color:var(--app-text-muted);font-size:12px;padding:8px;text-align:center">No connections to display.<br><small>Add dependencies or tags to see the local graph.</small></div>';
    return;
  }

  const subNodes = nodes.filter((n) => neighborIds.has(n.id));
  const subRels  = rels.filter((r) => neighborIds.has(r.from) && neighborIds.has(r.to));
  const deg      = degreeMap(subRels);

  container.innerHTML = '';
  container.style.position = 'relative';
  container.style.background = 'var(--pm-paper)';
  container.style.borderRadius = '8px';
  container.style.overflow = 'hidden';

  const canvas = new GraphCanvas(container, {
    layout: 'force',
    onSelectNode(id) {
      if (!id) return;
      canvas.setSelected(id);
      // Clicking a neighbor node navigates to its item detail
      if (id !== nodeId) {
        const n = nodes.find((nd) => nd.id === id);
        if (n && isItemNode(n)) {
          browserWindow().__app?.openItemDetail(id);
        }
      }
    },
    onOpenNode(id) {
      browserWindow().__app?.openItemDetail(id);
    },
    onContextMenu() { /* no context menu in local graph */ },
  });

  const canvasNodes: CanvasNode[] = subNodes.map((n) => nodeToCanvasNode(n, deg.get(n.id) || 0));
  const canvasEdges: CanvasEdge[] = subRels.map((r) => ({ from: r.from, to: r.to, type: r.type }));

  canvas.setData(canvasNodes, canvasEdges);
  canvas.setSelected(nodeId);
  canvas.setFilter({
    visibleNodeIds:    null,
    selectedId:        nodeId,
    query:             '',
    highlightRelTypes: new Set(),
    colorMode:         'status',
    colorTag:          '',
    criticalPathIds:   new Set(),
  });

  localGraphRegistry.set(containerId, canvas);
}
