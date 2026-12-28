import { LABEL_LENGTH, labelSize, nodeRoom, tickPhysics } from './graph-physics.js';
import { brandValue, brandPalette, brandRevision } from '../brand.js';
// ═══════════════════════════════════════════════════════════════
// GRAPH CANVAS — Triplicate knowledge graph
// Canvas 2D + physics simulation, no external dependencies
// Features: minimap, static graph layout, dot grid, tooltip,
//           keyboard nav, fly-to, gradient nodes, zoom HUD,
//           spatial partitioning, edge bundling, hierarchical layout
// ═══════════════════════════════════════════════════════════════

/** Display model for a single node rendered on the graph canvas: the id and label plus type, status, lane, degree, and optional tags, priority, and assignee used for sizing and coloring. */
export interface CanvasNode {
  id: string;
  label: string;
  type: string;
  status: string;
  lane: 'item' | 'facet' | 'external';
  degree: number;
  tags?: string[];
  priority?: number;
  assignee?: string;
}

/** An edge between two canvas node ids; `type` names the relation and selects its colour, falling back to grey for one the palette does not know. */
export interface CanvasEdge {
  from: string;
  to: string;
  type: string;
}

/** How nodes are placed: `force` (the default) keeps settling in a worker, `hierarchical` places them once and never reheats. */
export type LayoutMode = 'force' | 'hierarchical';

/** Configuration passed to the GraphCanvas constructor: selection, open, and context-menu callbacks plus optional layout, edge-bundling, and PNG export hooks. */
export interface GraphCanvasOptions {
  onSelectNode(id: string | null): void;
  onOpenNode(id: string): void;
  onContextMenu(id: string, x: number, y: number): void;
  onContextMenuEdge?(fromId: string, toId: string, type: string, x: number, y: number): void;
  layout?: LayoutMode;
  edgeBundling?: boolean;
  onExportPng?(canvas: HTMLCanvasElement): void;
  /** Heights at the top and the bottom of the canvas that controls cover, so that a fitted graph stays between them. */
  covered?(): { top: number; bottom: number };
}

/**
 * What the canvas leaves out or stresses. A node outside `visibleNodeIds` is neither drawn nor reachable by keyboard; edges
 * of a highlighted relation type and nodes of the critical path get emphasis. `query` is carried for the caller only: the
 * view applies it itself before fixing `visibleNodeIds`, and the canvas never reads it.
 */
export interface CanvasFilter {
  visibleNodeIds: Set<string> | null;
  selectedId: string | null;
  query: string;
  highlightRelTypes: Set<string>;
  colorMode: 'status' | 'type' | 'tag';
  colorTag: string;
  criticalPathIds: Set<string>;
}

// ── Palette ───────────────────────────────────────────────────
const STATUS_COLORS = brandPalette({
  open: '--pm-carbon', 'in-progress': '--pm-canary', in_progress: '--pm-canary',
  closed: '--pm-stamp', blocked: '--pm-rose', draft: '--pm-graphite', canceled: '--pm-graphite',
});
const TYPE_COLORS = brandPalette({ task: '--pm-carbon', feature: '--pm-stamp', epic: '--pm-carbon', bug: '--pm-graphite', milestone: '--pm-stamp', story: '--pm-carbon', chore: '--pm-graphite', release: '--pm-stamp' });
const TAG_PALETTE: ('--pm-carbon' | '--pm-stamp' | '--pm-graphite')[] = ['--pm-carbon', '--pm-stamp', '--pm-graphite'];
const TYPE_ABBR: Record<string, string> = { task: 'T', feature: 'F', epic: 'E', bug: 'B', milestone: 'M', story: 'S', chore: 'C', release: 'R' };
const LANE_COLOR = brandPalette({ item: '--pm-carbon', facet: '--pm-graphite', external: '--pm-stamp' });
const EDGE_COLOR = brandPalette({ PARENT_OF: '--pm-carbon', CHILD_OF: '--pm-carbon', DEPENDS_ON: '--pm-graphite', BLOCKED_BY: '--pm-graphite', HAS_TAG: '--pm-stamp', HAS_ASSIGNEE: '--pm-carbon', IN_SPRINT: '--pm-graphite', IN_RELEASE: '--pm-stamp' });

// ── Internal types ────────────────────────────────────────────
interface SimNode extends CanvasNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
  r: number;
  color: string;
}

interface SimEdge extends CanvasEdge {
  source: SimNode;
  target: SimNode;
}

interface EdgeGeometry {
  source: SimNode;
  target: SimNode;
  isBiDir: boolean;
  key: string;
  cpX: number;
  cpY: number;
  len: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  labelX: number;
  labelY: number;
  hitDistBase: number;
  midpointX: number;
  midpointY: number;
}

/** A particle flowing along an edge */
interface Particle {
  edge: SimEdge;
  t: number;     // 0..1 position along edge
  speed: number;
}

// ── Helpers ───────────────────────────────────────────────────
function nodeRadius(degree: number): number {
  return Math.max(8, Math.min(28, 8 + Math.sqrt(Math.max(0, degree)) * 4.2));
}

function statusColor(node: CanvasNode): string {
  if (node.lane === 'facet')    return LANE_COLOR.facet;
  if (node.lane === 'external') return LANE_COLOR.external;
  return STATUS_COLORS[node.status] ?? brandValue('--pm-graphite');
}

function getEdgeColor(type: string): string {
  return EDGE_COLOR[type] ?? brandValue('--pm-graphite');
}

function truncate(text: string, maxLen: number): string {
  return text.length > maxLen ? text.slice(0, maxLen - 1) + '…' : text;
}

/** Parses a six-digit `#rrggbb` hex color string into red, green, and blue byte values, returning null when the input does not match that format. */
function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function hexAlpha(hex: string, a: number): string {
  const c = hexToRgb(hex);
  if (!c) return hex;
  return `rgba(${c.r},${c.g},${c.b},${a})`;
}

/** Computes starting positions for the given nodes arranged along a golden-angle (sunflower) spiral so the force simulation begins evenly spread. */
function initialPositions(nodes: CanvasNode[]): Array<{ x: number; y: number }> {
  const golden = 2.399963;
  return nodes.map((_, i) => {
    const radius = 70 + Math.sqrt(i) * 60;
    const angle  = i * golden;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutQuart(t: number): number {
  return 1 - Math.pow(1 - t, 4);
}

/** Graham scan convex hull — returns hull in counter-clockwise order */
function convexHull(pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  if (pts.length < 3) return pts.slice();
  let bot = pts[0];
  for (const p of pts) if (p.y < bot.y || (p.y === bot.y && p.x < bot.x)) bot = p;
  const rest = pts.filter((p) => p !== bot);
  rest.sort((a, b) => {
    const ax = a.x - bot.x, ay = a.y - bot.y;
    const bx = b.x - bot.x, by = b.y - bot.y;
    const cross = ax * by - ay * bx;
    if (Math.abs(cross) < 1e-9) return (ax * ax + ay * ay) - (bx * bx + by * by);
    return -cross;
  });
  const hull: Array<{ x: number; y: number }> = [bot];
  for (const p of rest) {
    while (hull.length >= 2) {
      const a = hull[hull.length - 2], b = hull[hull.length - 1];
      if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0) hull.pop();
      else break;
    }
    hull.push(p);
  }
  return hull;
}

// escHtml is imported from utils.ts in graph.ts — canvas uses its own for DOM tooltip only
/** Escapes the four HTML-significant characters (ampersand, angle brackets, and double quote) so a string can be safely interpolated into DOM markup such as the canvas tooltip. */
function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Builds a tag-to-color map from a tag frequency map, assigning palette colors to the most frequent tags in descending order. */
export function tagColorMapFromFreq(freq: Map<string, number>): Map<string, string> {
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, TAG_PALETTE.length).map(([t]) => t);
  return new Map(top.map((t, i) => [t, brandValue(TAG_PALETTE[i])]));
}

// ═══════════════════════════════════════════════════════════════
// GraphCanvas class
// ═══════════════════════════════════════════════════════════════
/** Canvas 2D renderer and force-directed physics simulation for the knowledge graph: draws nodes, edges, particles, minimap, and HUD, and handles pan, zoom, drag, select, and keyboard interaction. */
export class GraphCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr: number;
  private w = 0;
  private h = 0;

  // Simulation
  private nodes: SimNode[] = [];
  private edges: SimEdge[] = [];
  private nodeMap = new Map<string, SimNode>();
  private alpha = 1;
  private paused = true;
  private settleWorker: Worker | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;

  // Physics constants (mutable for live slider control)
  private readonly ALPHA_MIN     = 0.001;
  private REPULSE       = 2000;
  private SPRING        = 0.065;
  private REST_LEN      = 140;
  private CENTER        = 0.010;
  private LINK_DIST_FAC = 80;

  // Camera
  private tx = 0;
  private ty = 0;
  private scale = 1;

  // Camera fly-to
  private flyTarget: { tx: number; ty: number; scale: number } | null = null;

  // Interaction
  private isDraggingNode   = false;
  private isDraggingCanvas = false;
  private dragNode: SimNode | null = null;
  private lastX = 0;
  private lastY = 0;
  private downX = 0;
  private downY = 0;
  private hasMoved = false;
  private hoveredId: string | null = null;
  private hoveredEdge: SimEdge | null = null;

  // Touch
  private touchDist = 0;
  private touchMidX = 0;
  private touchMidY = 0;

  // Particles
  private particles: Particle[] = [];
  private lastParticleSpawn = 0;

  // Pulse animation (selected node)
  private pulseT = 0;

  // Animated dash offset for cluster borders
  private dashOffset = 0;

  // Keyboard nav: ordered list of visible node ids
  private navOrder: string[] = [];

  // Filter
  private filter: CanvasFilter = {
    visibleNodeIds:    null,
    selectedId:        null,
    query:             '',
    highlightRelTypes: new Set(),
    colorMode:         'status',
    colorTag:          '',
    criticalPathIds:   new Set(),
  };

  // RAF + cleanup
  private rafId: number | null = null;
  private destroyed = false;
  private abortCtrl = new AbortController();
  private ro: ResizeObserver;

  // Bidirectional edge pairs (precomputed in setData)
  private biDirPairs = new Set<string>();

  // Tag→color map for tag colorMode (recomputed in recolorNodes)
  private tagColorMap = new Map<string, string>();

  // Layout mode
  private layout: LayoutMode = 'force';

  // Edge bundling
  private edgeBundling = false;

  // Spatial grid for culling
  private gridCells = new Map<number, SimNode[]>();
  private gridCellSize = 200;
  private gridOriginX = 0;
  private gridOriginY = 0;

  // Initial load zoom-to-fit
  private initialFitDone = false;
  private colorRevision = -1;

  // Callbacks
  private onSelectNode:   (id: string | null) => void;
  private onOpenNode:     (id: string) => void;
  private onContextMenu:  (id: string, x: number, y: number) => void;
  private onContextMenuEdge?: (fromId: string, toId: string, type: string, x: number, y: number) => void;
  private onExportPng:    ((canvas: HTMLCanvasElement) => void) | undefined;
  private covered:        () => { top: number; bottom: number };

  constructor(container: HTMLElement, options: GraphCanvasOptions) {
    this.onSelectNode  = options.onSelectNode;
    this.onOpenNode    = options.onOpenNode;
    this.onContextMenu = options.onContextMenu;
    this.onContextMenuEdge = options.onContextMenuEdge;
    this.onExportPng   = options.onExportPng;
    this.covered       = options.covered ?? (() => ({ top: 0, bottom: 0 }));
    this.layout        = options.layout ?? 'force';
    this.edgeBundling  = options.edgeBundling ?? false;

    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText =
      'width:100%;height:100%;display:block;touch-action:none;cursor:grab;outline:none;';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Project relationships. Use arrow keys to select a node, Enter to open it, and Tab to leave the graph.');
    container.appendChild(this.canvas);

    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D not available');
    this.ctx = ctx;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(container);
    this.onResize();
    this.bindEvents();
    this.startLoop();
  }

  // ── Public API ─────────────────────────────────────────────

  /** Loads the given nodes and edges into the simulation, preserving prior node positions where possible, precomputing bidirectional edge pairs, recoloring nodes, and settling force layouts before the first zoom-to-fit. */
  setData(nodes: CanvasNode[], edges: CanvasEdge[]): void {
    this.cancelSettle();
    const prevPos = new Map(this.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const initPos = initialPositions(nodes);

    this.nodes = nodes.map((node, i) => {
      const prev = prevPos.get(node.id);
      return {
        ...node,
        x:  prev?.x ?? initPos[i].x,
        y:  prev?.y ?? initPos[i].y,
        vx: 0,
        vy: 0,
        fx: null,
        fy: null,
        r:  nodeRadius(node.degree),
        color: statusColor(node),
      };
    });

    this.nodeMap = new Map(this.nodes.map((n) => [n.id, n]));

    this.edges = edges.flatMap((e) => {
      const source = this.nodeMap.get(e.from);
      const target = this.nodeMap.get(e.to);
      return source && target ? [{ ...e, source, target }] : [];
    });

    this.alpha     = 1;
    this.particles = [];
    this.navOrder  = nodes.map((n) => n.id);

    // Precompute bidirectional edge pairs
    const edgeKeySet = new Set(this.edges.map((e) => `${e.source.id}→${e.target.id}`));
    this.biDirPairs = new Set<string>();
    for (const e of this.edges) {
      if (edgeKeySet.has(`${e.target.id}→${e.source.id}`)) {
        this.biDirPairs.add([e.source.id, e.target.id].sort().join('|'));
      }
    }

    this.recolorNodes();

    // Force layouts fit only after their first complete worker result.
    if (this.layout === 'hierarchical') {
      this.applyHierarchicalLayout();
      this.fitInitialView();
    } else {
      this.reheat();
    }

    this.hoveredId = null;
    this.hoveredEdge = null;
    this.hideTooltip();
  }

  /** Merges a partial filter into the current filter, rebuilding keyboard-navigation order, resetting flow particles when the selection changes, and recoloring nodes when the color mode or tag changes. */
  setFilter(filter: Partial<CanvasFilter>): void {
    const prevMode = this.filter.colorMode;
    const prevTag  = this.filter.colorTag;
    this.filter = { ...this.filter, ...filter };
    this.navOrder = this.nodes
      .filter((n) => !this.filter.visibleNodeIds || this.filter.visibleNodeIds.has(n.id))
      .map((n) => n.id);
    if ('selectedId' in filter) {
      this.particles = [];
      this.lastParticleSpawn = 0;
    }
    if (filter.colorMode !== undefined && filter.colorMode !== prevMode) this.recolorNodes();
    else if (filter.colorTag !== undefined && filter.colorTag !== prevTag) this.recolorNodes();
  }

  /** Returns the current tag-to-color map used when coloring nodes by tag. */
  getTagColorMap(): Map<string, string> { return this.tagColorMap; }

  // Live physics control — used by the physics sliders panel
  /** Updates one or more live physics constants (repulsion, link distance, center gravity, link strength) and reheats the simulation so the new values take effect. */
  setPhysicsParams(params: {
    repulsion?: number;
    linkDistance?: number;
    centerForce?: number;
    linkStrength?: number;
  }): void {
    if (params.repulsion   !== undefined) this.REPULSE  = params.repulsion;
    if (params.linkDistance !== undefined) { this.REST_LEN = params.linkDistance; this.LINK_DIST_FAC = params.linkDistance * 0.57; }
    if (params.centerForce !== undefined) this.CENTER   = params.centerForce;
    if (params.linkStrength !== undefined) this.SPRING  = params.linkStrength;
    this.reheat();
  }

  /** Returns the current physics constants (repulsion, link distance, center force, and link strength) so external sliders can reflect them. */
  getPhysicsParams(): { repulsion: number; linkDistance: number; centerForce: number; linkStrength: number } {
    return { repulsion: this.REPULSE, linkDistance: this.REST_LEN, centerForce: this.CENTER, linkStrength: this.SPRING };
  }

  /** Sets the selected node id, resets flow particles, and flies the camera to the node when an id is given. */
  setSelected(id: string | null): void {
    this.filter = { ...this.filter, selectedId: id };
    this.particles = [];
    this.lastParticleSpawn = 0;
    if (id) {
      const node = this.nodeMap.get(id);
      if (node) this.flyTo(node);
    }
  }

  /** Flies the camera to center on the node with the given id, if it exists. */
  jumpToNode(id: string): void {
    const node = this.nodeMap.get(id);
    if (node) this.flyTo(node);
  }

  /** Animates the camera to frame all visible nodes with padding by setting a fly-to target computed from their bounding box. */
  fitView(): void {
    if (!this.nodes.length) return;
    // The nodes are about to move, so the view is fitted once more when they have.
    if (this.settleTimer !== null || this.settleWorker) this.initialFitDone = false;
    const vis = this.filter.visibleNodeIds;
    const ns  = vis ? this.nodes.filter((n) => vis.has(n.id)) : this.nodes;
    if (!ns.length) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of ns) {
      const { half, above, below } = nodeRoom(n);
      minX = Math.min(minX, n.x - half);
      minY = Math.min(minY, n.y - above);
      maxX = Math.max(maxX, n.x + half);
      maxY = Math.max(maxY, n.y + below);
    }
    const pad = 24;
    const { top, bottom } = this.covered();
    // Controls can cover nearly all of a phone; then the graph takes a third of the canvas and reaches below them.
    const free = Math.max(this.h - top - bottom, this.h / 3);
    const s   = Math.min((this.w - pad * 2) / (maxX - minX), (free - pad * 2) / (maxY - minY), 1.6);
    this.flyTarget = {
      tx:    this.w / 2 - ((minX + maxX) / 2) * s,
      ty:    Math.min(top, this.h - free) + free / 2 - ((minY + maxY) / 2) * s,
      scale: s,
    };
  }

  /** Recompute a settled graph layout immediately, without ambient motion. */
  togglePhysics(): boolean {
    this.reheat();
    // The hierarchy has no forces, so nothing moves and the view stays.
    if (this.settleTimer !== null) this.initialFitDone = false;
    return true;
  }

  /** Cancel superseded control requests and stop their background computation. */
  private cancelSettle(): void {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.settleWorker?.terminate();
    this.settleWorker = null;
  }

  /** Fit the first nonempty layout once; empty data cannot consume the initial fit. */
  private fitInitialView(): void {
    if (this.initialFitDone || !this.nodes.length) return;
    this.fitView();
    this.initialFitDone = true;
  }

  /** Coalesce controls and compute all 180 steps off the main thread before painting. */
  reheat(): void {
    this.cancelSettle();
    if (this.destroyed || this.layout !== 'force') return;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      const worker = new Worker(new URL('./graph-settle-worker.js', import.meta.url), { type: 'module' });
      this.settleWorker = worker;
      worker.onmessage = (event: MessageEvent<{ x: number; y: number; vx: number; vy: number }[]>) => {
        if (this.settleWorker !== worker) return;
        event.data.forEach((position, index) => Object.assign(this.nodes[index], position));
        worker.terminate();
        this.settleWorker = null;
        this.fitInitialView();
      };
      worker.onerror = () => this.cancelSettle();
      worker.postMessage({ nodes: this.nodes, edges: this.edges, params: { ...this.getPhysicsParams(), facetDistance: this.LINK_DIST_FAC }, tags: this.filter.colorMode === 'tag' ? [...this.tagColorMap.keys()] : [] });
    }, 75);
  }

  /** Switches to the given layout, applying the topological hierarchical layout or, for force mode, jittering node positions and reheating the simulation. */
  setLayout(layout: LayoutMode): void {
    if (this.layout === layout) return;
    this.cancelSettle();
    this.layout = layout;
    if (layout === 'hierarchical') {
      this.applyHierarchicalLayout();
      this.fitInitialView();
    } else {
      // Scatter nodes slightly and reheat force simulation
      for (const [index, n] of this.nodes.entries()) {
        n.x += Math.cos(index * 2.399963) * 20;
        n.y += Math.sin(index * 2.399963) * 20;
      }
      this.reheat();
    }
  }

  /** Enables or disables edge bundling, which routes many same-type edges with control points biased toward a shared centroid. */
  setEdgeBundling(enabled: boolean): void {
    this.edgeBundling = enabled;
  }

  /** Exports the canvas as a PNG, delegating to the configured callback if provided, otherwise triggering a browser download of the canvas image data. */
  exportPng(): void {
    if (this.onExportPng) {
      this.onExportPng(this.canvas);
      return;
    }
    // Default: trigger download
    try {
      const link = document.createElement('a');
      link.download = 'graph-export.png';
      link.href = this.canvas.toDataURL('image/png');
      link.click();
    } catch { /* Canvas tainted — cannot export */ }
  }

  private applyHierarchicalLayout(): void {
    // Topological-sort-based hierarchical layout
    // Build adjacency for layering
    const inDeg = new Map<string, number>();
    const adjOut = new Map<string, string[]>();
    for (const n of this.nodes) {
      inDeg.set(n.id, 0);
      adjOut.set(n.id, []);
    }
    for (const e of this.edges) {
      inDeg.set(e.target.id, (inDeg.get(e.target.id) ?? 0) + 1);
      adjOut.get(e.source.id)?.push(e.target.id);
    }

    // BFS layering from roots (nodes with in-degree 0)
    const layers: string[][] = [];
    const assigned = new Set<string>();
    let frontier = [...inDeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
    if (!frontier.length && this.nodes.length > 0) {
      frontier = [this.nodes[0].id];
    }

    while (frontier.length) {
      layers.push(frontier);
      for (const id of frontier) assigned.add(id);
      const next = new Set<string>();
      for (const id of frontier) {
        for (const child of adjOut.get(id) ?? []) {
          if (!assigned.has(child)) {
            next.add(child);
          }
        }
      }
      frontier = [...next];
    }

    // Assign unassigned nodes to last layer
    for (const n of this.nodes) {
      if (!assigned.has(n.id)) {
        layers[layers.length - 1]?.push(n.id) ?? layers.push([n.id]);
      }
    }

    // Position nodes in layers
    const layerSpacing = 180;
    const nodeSpacing = 100;
    const startY = -((layers.length - 1) * layerSpacing) / 2;

    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li];
      const startX = -((layer.length - 1) * nodeSpacing) / 2;
      for (let ni = 0; ni < layer.length; ni++) {
        const node = this.nodeMap.get(layer[ni]);
        if (node) {
          node.x = startX + ni * nodeSpacing;
          node.y = startY + li * layerSpacing;
          node.vx = 0;
          node.vy = 0;
        }
      }
    }

    // Freeze positions for hierarchical mode
    this.alpha = 0.005;
  }

  /** Rebuild the spatial grid for culling */
  private rebuildGrid(): void {
    this.gridCells.clear();
    if (!this.nodes.length) return;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y);
    }

    this.gridOriginX = minX - this.gridCellSize;
    this.gridOriginY = minY - this.gridCellSize;
    const cs = this.gridCellSize;

    for (const n of this.nodes) {
      const cx = Math.floor((n.x - this.gridOriginX) / cs);
      const cy = Math.floor((n.y - this.gridOriginY) / cs);
      const key = cx * 10000 + cy;
      let cell = this.gridCells.get(key);
      if (!cell) { cell = []; this.gridCells.set(key, cell); }
      cell.push(n);
    }
  }

  /** Get all nodes within a world-space rectangle */
  private getNodesInRect(wx1: number, wy1: number, wx2: number, wy2: number): SimNode[] {
    const cs = this.gridCellSize;
    const cx1 = Math.floor((wx1 - this.gridOriginX) / cs);
    const cy1 = Math.floor((wy1 - this.gridOriginY) / cs);
    const cx2 = Math.floor((wx2 - this.gridOriginX) / cs);
    const cy2 = Math.floor((wy2 - this.gridOriginY) / cs);

    const result: SimNode[] = [];
    for (let cx = cx1; cx <= cx2; cx++) {
      for (let cy = cy1; cy <= cy2; cy++) {
        const cell = this.gridCells.get(cx * 10000 + cy);
        if (cell) {
          for (const n of cell) {
            if (n.x >= wx1 && n.x <= wx2 && n.y >= wy1 && n.y <= wy2) {
              result.push(n);
            }
          }
        }
      }
    }
    return result;
  }

  private isSameEdge(a: SimEdge, b: SimEdge | null): boolean {
    if (!b) return false;
    return a.source.id === b.source.id && a.target.id === b.target.id && a.type === b.type;
  }

  /** Returns the bidirectional edge key, flag, and curve direction for the given source/target node pair. */
  private edgeBidirInfo(s: SimNode, t: SimNode): { key: string; isBiDir: boolean; curveDir: number } {
    const key = [s.id, t.id].sort().join('|');
    const isBiDir = this.biDirPairs.has(key);
    const curveDir = isBiDir ? (s.id < t.id ? 1 : -1) : 0;
    return { key, isBiDir, curveDir };
  }

  /** Computes the start and end points of an edge segment, offset from the node radii along the unit direction vector. */
  private edgeEndpoints(s: SimNode, t: SimNode, nx: number, ny: number): { x1: number; y1: number; x2: number; y2: number } {
    const x1 = s.x + nx * s.r;
    const y1 = s.y + ny * s.r;
    const x2 = t.x - nx * (t.r + 7);
    const y2 = t.y - ny * (t.r + 7);
    return { x1, y1, x2, y2 };
  }

  private buildEdgeGeometry(edge: SimEdge): EdgeGeometry {
    const { source: s, target: t } = edge;

    const dx = t.x - s.x || 0.01;
    const dy = t.y - s.y || 0.01;
    const len = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
    const nx = dx / len;
    const ny = dy / len;
    const px = -dy / len;
    const py = dx / len;

    const { key, isBiDir, curveDir } = this.edgeBidirInfo(s, t);
    const cpOffset = isBiDir ? len * 0.22 * curveDir : 0;
    const cpX = (s.x + t.x) / 2 + px * cpOffset;
    const cpY = (s.y + t.y) / 2 + py * cpOffset;

    const { x1, y1, x2, y2 } = this.edgeEndpoints(s, t, nx, ny);

    const qX = (u: number): number => (1 - u) * (1 - u) * x1 + 2 * (1 - u) * u * cpX + u * u * x2;
    const qY = (u: number): number => (1 - u) * (1 - u) * y1 + 2 * (1 - u) * u * cpY + u * u * y2;

    const midU = 0.5;
    const labelX = isBiDir ? qX(midU) : (x1 + x2) / 2;
    const labelY = isBiDir ? qY(midU) : (y1 + y2) / 2;

    return {
      source: s,
      target: t,
      isBiDir,
      key,
      cpX,
      cpY,
      len,
      x1,
      y1,
      x2,
      y2,
      labelX,
      labelY,
      hitDistBase: 0.8 + (9 / Math.max(this.scale, 0.1)),
      midpointX: (x1 + x2) / 2,
      midpointY: (y1 + y2) / 2,
    };
  }

  private distancePointToSegmentSq(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ): number {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const wx = px - x1;
    const wy = py - y1;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-9) {
      return wx * wx + wy * wy;
    }
    let t = (wx * vx + wy * vy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const cx = x1 + vx * t;
    const cy = y1 + vy * t;
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy;
  }

  private distancePointToQuadraticSq(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    cpx: number,
    cpy: number,
  ): number {
    let best = Infinity;
    const steps = 24;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      const x = omt * omt * x1 + 2 * omt * t * cpx + t * t * x2;
      const y = omt * omt * y1 + 2 * omt * t * cpy + t * t * y2;
      const dx = px - x;
      const dy = py - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    }
    return best;
  }

  private hitTestEdge(wx: number, wy: number): SimEdge | null {
    const vis = this.filter.visibleNodeIds;
    let best: SimEdge | null = null;
    let bestDist = Infinity;

    for (const edge of this.edges) {
      if (vis && !vis.has(edge.source.id) && !vis.has(edge.target.id)) continue;
      const g = this.buildEdgeGeometry(edge);
      const d2 = g.isBiDir
        ? this.distancePointToQuadraticSq(wx, wy, g.x1, g.y1, g.x2, g.y2, g.cpX, g.cpY)
        : this.distancePointToSegmentSq(wx, wy, g.x1, g.y1, g.x2, g.y2);
      if (d2 <= g.hitDistBase * g.hitDistBase && d2 < bestDist) {
        best = edge;
        bestDist = d2;
      }
    }

    return best;
  }

  /** Tears down the canvas: stops the animation loop and initial-fit timer, aborts bound event listeners, disconnects the ResizeObserver, and removes the canvas and its tooltip from the DOM. */
  destroy(): void {
    this.cancelSettle();
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.abortCtrl.abort();
    this.ro.disconnect();
    this.canvas.remove();
    const tt = document.getElementById('gc-tooltip');
    if (tt) tt.remove();
  }

  // ── Color computation ──────────────────────────────────────

  private computeNodeColor(node: SimNode): string {
    if (node.lane === 'facet')    return LANE_COLOR.facet;
    if (node.lane === 'external') return LANE_COLOR.external;
    const mode = this.filter.colorMode;
    if (mode === 'type') {
      return TYPE_COLORS[node.type.toLowerCase()] ?? brandValue('--pm-graphite');
    }
    if (mode === 'tag') {
      for (const t of node.tags ?? []) {
        const c = this.tagColorMap.get(t);
        if (c) return c;
      }
      return brandValue('--pm-graphite');
    }
    return statusColor(node);
  }

  private recolorNodes(): void {
    this.colorRevision = brandRevision();
    if (this.filter.colorMode === 'tag') {
      const freq = new Map<string, number>();
      for (const n of this.nodes) {
        for (const t of n.tags ?? []) freq.set(t, (freq.get(t) ?? 0) + 1);
      }
      this.tagColorMap = tagColorMapFromFreq(freq);
    } else {
      this.tagColorMap = new Map();
    }
    for (const node of this.nodes) node.color = this.computeNodeColor(node);
  }

  /** Leaves the view to the reader: whatever the layout still does, it is not fitted any more. */
  private takeView(): void {
    this.flyTarget = null;
    this.initialFitDone = true;
  }

  // ── Fly-to ─────────────────────────────────────────────────

  private flyTo(node: SimNode): void {
    this.takeView();
    const targetScale = Math.min(Math.max(this.scale, 1.2), 2.2);
    this.flyTarget = {
      tx:    this.w / 2 - node.x * targetScale,
      ty:    this.h / 2 - node.y * targetScale,
      scale: targetScale,
    };
  }

  private advanceFly(): void {
    if (!this.flyTarget) return;
    const speed = 1;
    this.tx    = lerp(this.tx,    this.flyTarget.tx,    speed);
    this.ty    = lerp(this.ty,    this.flyTarget.ty,    speed);
    this.scale = lerp(this.scale, this.flyTarget.scale, speed);
    const distTx    = Math.abs(this.tx    - this.flyTarget.tx);
    const distTy    = Math.abs(this.ty    - this.flyTarget.ty);
    const distScale = Math.abs(this.scale - this.flyTarget.scale);
    if (distTx < 0.5 && distTy < 0.5 && distScale < 0.002) {
      this.tx    = this.flyTarget.tx;
      this.ty    = this.flyTarget.ty;
      this.scale = this.flyTarget.scale;
      this.flyTarget = null;
    }
  }

  // ── Keyboard navigation ────────────────────────────────────

  private navigateToNeighbor(direction: 'next' | 'prev' | 'first-neighbor'): void {
    const sel = this.filter.selectedId;

    if (direction === 'first-neighbor' && sel) {
      const outEdge = this.edges.find((e) => e.source.id === sel || e.target.id === sel);
      if (!outEdge) return;
      const neighbor = outEdge.source.id === sel ? outEdge.target : outEdge.source;
      this.filter = { ...this.filter, selectedId: neighbor.id };
      this.particles = [];
      this.onSelectNode(neighbor.id);
      this.flyTo(neighbor);
      return;
    }

    const order = this.navOrder;
    if (!order.length) return;
    const idx = sel ? order.indexOf(sel) : -1;
    let nextIdx: number;
    if (direction === 'prev') {
      nextIdx = idx <= 0 ? order.length - 1 : idx - 1;
    } else {
      nextIdx = idx >= order.length - 1 ? 0 : idx + 1;
    }
    const nextId = order[nextIdx];
    this.filter    = { ...this.filter, selectedId: nextId };
    this.particles = [];
    this.onSelectNode(nextId);
    const node = this.nodeMap.get(nextId);
    if (node) this.flyTo(node);
  }

  // ── Physics simulation ─────────────────────────────────────

  /** Advance active frame physics using the same calculation as the settle worker. */
  private tick(dt: number): void {
    void dt;
    if (this.paused || this.alpha < this.ALPHA_MIN) return;
    this.alpha = tickPhysics(this.nodes, this.edges, { ...this.getPhysicsParams(), facetDistance: this.LINK_DIST_FAC }, this.filter.colorMode === 'tag' ? new Set(this.tagColorMap.keys()) : new Set(), this.alpha);
  }

  // ── Draw ───────────────────────────────────────────────────

  private draw(): void {
    const { ctx, w, h } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w * this.dpr, h * this.dpr);

    if (this.colorRevision !== brandRevision()) this.recolorNodes();

    // Background
    ctx.fillStyle = brandValue('--pm-paper');
    ctx.fillRect(0, 0, w * this.dpr, h * this.dpr);

    // Dot grid (screen-space)
    this.drawGrid();

    // World-space transforms
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.translate(this.tx, this.ty);
    ctx.scale(this.scale, this.scale);

    const sel  = this.filter.selectedId;
    const vis  = this.filter.visibleNodeIds;
    const hrel = this.filter.highlightRelTypes;

    const hov = this.hoveredId;

    const isHighlightedEdge = (e: SimEdge): boolean => {
      if (sel && (e.source.id === sel || e.target.id === sel)) return true;
      if (hov && (e.source.id === hov || e.target.id === hov)) return true;
      if (hrel.size > 0 && hrel.has(e.type)) return true;
      return false;
    };

    // Precompute hovered-node neighbors for dimming
    const hovNeighbors = hov ? new Set<string>(
      this.edges
        .filter((e) => e.source.id === hov || e.target.id === hov)
        .flatMap((e) => [e.source.id, e.target.id])
    ) : null;

    const nodeOpacity = (nd: SimNode): number => {
      if (vis && !vis.has(nd.id)) return 0.07;
      // Selected node dims unrelated nodes
      if (sel) {
        if (nd.id === sel) return 1;
        const connectedToSel = this.edges.some(
          (e) => (e.source.id === sel && e.target.id === nd.id) ||
                 (e.target.id === sel && e.source.id === nd.id),
        );
        return connectedToSel ? 0.85 : 0.15;
      }
      // Hovered node softly highlights neighbors
      if (hov && hovNeighbors && !sel) {
        if (nd.id === hov) return 1;
        return hovNeighbors.has(nd.id) ? 0.85 : 0.45;
      }
      return 1;
    };

    // Rebuild spatial grid for culling
    this.rebuildGrid();

    // Compute viewport in world-space for culling
    const vpLeft   = -this.tx / this.scale;
    const vpTop    = -this.ty / this.scale;
    const vpRight  = vpLeft + this.w / this.scale;
    const vpBottom = vpTop  + this.h / this.scale;
    const cullPad  = 100;
    const visibleNodesSet = new Set<string>();
    const vpNodes = this.getNodesInRect(
      vpLeft - cullPad, vpTop - cullPad,
      vpRight + cullPad, vpBottom + cullPad,
    );
    for (const n of vpNodes) visibleNodesSet.add(n.id);

    // Tag cluster blobs (behind everything)
    this.drawTagClusters(visibleNodesSet);

    // Edges (back) — cull edges whose endpoints are both off-screen
    if (this.edgeBundling && !sel) {
      this.drawBundledEdges(nodeOpacity, isHighlightedEdge, visibleNodesSet);
    } else {
      for (const e of this.edges) {
        if (!visibleNodesSet.has(e.source.id) && !visibleNodesSet.has(e.target.id)) continue;
        const op = Math.min(nodeOpacity(e.source), nodeOpacity(e.target));
        this.drawEdge(e, op, isHighlightedEdge(e));
      }
    }

    // Particles
    this.drawParticles();

    // Nodes — only draw those in viewport
    for (const nd of vpNodes) {
      this.drawNode(nd, nodeOpacity(nd), nd.id === sel, nd.id === this.hoveredId);
    }

    ctx.restore();

    // Screen-space HUD + minimap
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    this.drawHud();
    this.drawMinimap();
    ctx.restore();

    // DOM tooltip
    this.renderTooltip();
  }

  // ── Tag cluster blobs ─────────────────────────────────────

  private drawTagClusters(visibleNodesSet: Set<string>): void {
    if (this.filter.colorMode !== 'tag' || this.tagColorMap.size === 0) return;

    const vis = this.filter.visibleNodeIds;
    const { ctx } = this;

    // Group visible, on-screen nodes by their primary tag
    const tagGroups = new Map<string, SimNode[]>();
    for (const nd of this.nodes) {
      if (!visibleNodesSet.has(nd.id)) continue;
      if (vis && !vis.has(nd.id)) continue;
      for (const t of nd.tags ?? []) {
        if (this.tagColorMap.has(t)) {
          if (!tagGroups.has(t)) tagGroups.set(t, []);
          tagGroups.get(t)!.push(nd);
          break;
        }
      }
    }

    for (const [tag, nodes] of tagGroups) {
      if (nodes.length < 1) continue;
      const color = this.tagColorMap.get(tag)!;
      const rgb = hexToRgb(color);
      if (!rgb) continue;

      ctx.save();
      ctx.globalAlpha = 1;

      const PAD = 30;

      if (nodes.length === 1) {
        // Single node: radial halo
        const nd = nodes[0];
        const haloR = nd.r + PAD * 1.2;
        const grad = ctx.createRadialGradient(nd.x, nd.y, nd.r, nd.x, nd.y, haloR);
        grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},0.10)`);
        grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, haloR, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
      } else {
        // Multiple nodes: smooth convex hull blob
        const hull = convexHull(nodes.map((nd) => ({ x: nd.x, y: nd.y })));
        if (hull.length < 2) {
          ctx.restore();
          continue;
        }

        // Expand hull points outward from centroid
        const centX = hull.reduce((s, p) => s + p.x, 0) / hull.length;
        const centY = hull.reduce((s, p) => s + p.y, 0) / hull.length;
        const expanded = hull.map((p) => {
          const dx = p.x - centX;
          const dy = p.y - centY;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          return { x: p.x + (dx / d) * PAD, y: p.y + (dy / d) * PAD };
        });

        const hn = expanded.length;

        // Draw blob using catmull-rom spline through expanded hull
        ctx.beginPath();
        for (let i = 0; i < hn; i++) {
          const p0 = expanded[(i - 1 + hn) % hn];
          const p1 = expanded[i];
          const p2 = expanded[(i + 1) % hn];
          const p3 = expanded[(i + 2) % hn];

          if (i === 0) {
            ctx.moveTo((p0.x + p1.x) / 2, (p0.y + p1.y) / 2);
          }
          const cp1x = p1.x + (p2.x - p0.x) / 6;
          const cp1y = p1.y + (p2.y - p0.y) / 6;
          const cp2x = p2.x - (p3.x - p1.x) / 6;
          const cp2y = p2.y - (p3.y - p1.y) / 6;
          ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, (p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
        }
        ctx.closePath();

        // Translucent fill
        ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},0.055)`;
        ctx.fill();

        // Animated glowing border (marching ants)
        ctx.shadowColor    = color;
        ctx.shadowBlur = 0;
        ctx.strokeStyle    = `rgba(${rgb.r},${rgb.g},${rgb.b},0.28)`;
        ctx.lineWidth      = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.lineDashOffset = this.dashOffset;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
        ctx.shadowBlur = 0;

        // Tag label near centroid top edge
        if (this.scale > 0.18) {
          const topY = Math.min(...expanded.map((p) => p.y)) - 6;
          ctx.font        = `600 10px ${brandValue('--pm-font-body')}`;
          ctx.textAlign   = 'center';
          ctx.textBaseline = 'bottom';
          ctx.globalAlpha  = 0.55;
          ctx.fillStyle    = color;
          ctx.shadowColor  = color;
          ctx.shadowBlur = 0;
          ctx.fillText(`#${tag}`, centX, topY);
          ctx.shadowBlur = 0;
          ctx.globalAlpha  = 1;
        }
      }

      ctx.restore();
    }
  }

  // ── Dot grid ───────────────────────────────────────────────

  private drawGrid(): void {
    const { ctx, dpr } = this;
    const W = this.w * dpr;
    const H = this.h * dpr;
    const spacing = 28 * this.scale * dpr;
    if (spacing < 8) return;

    const ox = ((this.tx * dpr % spacing) + spacing) % spacing;
    const oy = ((this.ty * dpr % spacing) + spacing) % spacing;

    ctx.save();
    ctx.fillStyle = brandValue('--pm-graphite');
    const r = 1.2 * dpr;

    for (let x = ox; x < W; x += spacing) {
      for (let y = oy; y < H; y += spacing) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // ── Minimap ────────────────────────────────────────────────

  private drawMinimap(): void {
    // On a phone the picture would cover the graph that it explains.
    if (matchMedia('(max-width: 768px)').matches) return;
    if (this.nodes.length < 3) return;
    const { ctx, w, h } = this;

    const mmW = 148, mmH = 108;
    const mmX = w - mmW - 14;
    const mmY = h - mmH - 14;
    const pad = 12;

    // Graph bounds
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const nd of this.nodes) {
      minX = Math.min(minX, nd.x); minY = Math.min(minY, nd.y);
      maxX = Math.max(maxX, nd.x); maxY = Math.max(maxY, nd.y);
    }
    const gw = (maxX - minX) || 1;
    const gh = (maxY - minY) || 1;
    const s  = Math.min((mmW - pad * 2) / gw, (mmH - pad * 2) / gh);

    const toMm = (x: number, y: number) => ({
      x: mmX + pad + (x - minX) * s,
      y: mmY + pad + (y - minY) * s,
    });

    ctx.save();

    // Panel background
    ctx.fillStyle   = brandValue('--pm-sheet');
    ctx.strokeStyle = brandValue('--pm-graphite');
    ctx.lineWidth   = 1;
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(mmX, mmY, mmW, mmH, 8);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(mmX, mmY, mmW, mmH);
      ctx.strokeRect(mmX, mmY, mmW, mmH);
    }

    // Clip to minimap area
    ctx.beginPath();
    ctx.rect(mmX + 1, mmY + 1, mmW - 2, mmH - 2);
    ctx.clip();

    // Edges
    ctx.strokeStyle = brandValue('--pm-graphite');
    ctx.lineWidth   = 0.7;
    for (const e of this.edges) {
      const a = toMm(e.source.x, e.source.y);
      const b = toMm(e.target.x, e.target.y);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Nodes
    const sel = this.filter.selectedId;
    const vis = this.filter.visibleNodeIds;
    for (const nd of this.nodes) {
      const { x, y } = toMm(nd.x, nd.y);
      const r   = nd.id === sel ? 4 : 2;
      const dim = !!(vis && !vis.has(nd.id));
      ctx.globalAlpha = dim ? 0.18 : nd.id === sel ? 1 : 0.65;
      if (nd.id === sel) {
        ctx.shadowColor = nd.color;
        ctx.shadowBlur = 0;
      }
      ctx.fillStyle = nd.color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;

    // Viewport box
    const vpX1 = (-this.tx) / this.scale;
    const vpY1 = (-this.ty) / this.scale;
    const vpX2 = vpX1 + this.w / this.scale;
    const vpY2 = vpY1 + this.h / this.scale;
    const va   = toMm(vpX1, vpY1);
    const vb   = toMm(vpX2, vpY2);
    ctx.strokeStyle = brandValue('--pm-graphite');
    ctx.lineWidth   = 1.2;
    ctx.strokeRect(
      Math.min(va.x, vb.x), Math.min(va.y, vb.y),
      Math.abs(vb.x - va.x), Math.abs(vb.y - va.y),
    );

    ctx.restore();
  }

  // ── Particles ──────────────────────────────────────────────

  private drawParticles(): void {
    const { ctx } = this;
    for (const p of this.particles) {
      const e = p.edge;
      const s = e.source;
      const t = e.target;
      const x = lerp(s.x, t.x, p.t);
      const y = lerp(s.y, t.y, p.t);
      const color = getEdgeColor(e.type);
      const fade  = p.t < 0.12 ? p.t / 0.12 : p.t > 0.88 ? (1 - p.t) / 0.12 : 1;

      ctx.save();
      ctx.globalAlpha = 0.88 * fade;
      ctx.fillStyle   = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(x, y, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // ── Bundled edges ────────────────────────────────────────

  private drawBundledEdges(
    nodeOpacity: (nd: SimNode) => number,
    isHighlightedEdge: (e: SimEdge) => boolean,
    visibleNodesSet: Set<string>,
  ): void {
    const { ctx } = this;
    // Group edges by type and draw as bundled curves through centroid
    const byType = new Map<string, SimEdge[]>();
    for (const e of this.edges) {
      if (!visibleNodesSet.has(e.source.id) && !visibleNodesSet.has(e.target.id)) continue;
      let arr = byType.get(e.type);
      if (!arr) { arr = []; byType.set(e.type, arr); }
      arr.push(e);
    }

    for (const [type, edges] of byType) {
      if (edges.length < 4) {
        // Too few edges to bundle — draw normally
        for (const e of edges) {
          const op = Math.min(nodeOpacity(e.source), nodeOpacity(e.target));
          this.drawEdge(e, op, isHighlightedEdge(e));
        }
        continue;
      }

      const color = getEdgeColor(type);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.5;
      ctx.globalAlpha = 0.25;

      // Compute centroid of all edge endpoints
      let cx = 0, cy = 0, count = 0;
      for (const e of edges) {
        cx += e.source.x + e.target.x;
        cy += e.source.y + e.target.y;
        count += 2;
      }
      cx /= count; cy /= count;

      for (const e of edges) {
        const op = Math.min(nodeOpacity(e.source), nodeOpacity(e.target));
        if (op < 0.1) continue;
        ctx.globalAlpha = op * 0.3;
        ctx.beginPath();
        ctx.moveTo(e.source.x, e.source.y);
        // Bezier through a point biased toward centroid
        const mx = (e.source.x + e.target.x) / 2;
        const my = (e.source.y + e.target.y) / 2;
        const bpx = mx + (cx - mx) * 0.3;
        const bpy = my + (cy - my) * 0.3;
        ctx.quadraticCurveTo(bpx, bpy, e.target.x, e.target.y);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  // ── Edge ───────────────────────────────────────────────────

  private drawEdge(edge: SimEdge, opacity: number, highlighted: boolean): void {
    const { ctx } = this;
    const { source: s, target: t } = edge;
    const onCritPath = this.filter.criticalPathIds.has(s.id) && this.filter.criticalPathIds.has(t.id);

    const dx  = t.x - s.x;
    const dy  = t.y - s.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) return;

    // Perpendicular unit vector
    const px = -dy / len;
    const py =  dx / len;

    // Determine curvature direction for bidirectional edges
    const { isBiDir, curveDir } = this.edgeBidirInfo(s, t);
    const curvature = isBiDir ? 0.22 : 0.0;
    const cpFactor  = len * curvature * curveDir;

    // Control point (on the perpendicular bisector)
    const cpX = (s.x + t.x) / 2 + px * cpFactor;
    const cpY = (s.y + t.y) / 2 + py * cpFactor;

    // Start/end points offset from node radii
    const nx = dx / len;
    const ny = dy / len;
    const { x1, y1, x2, y2 } = this.edgeEndpoints(s, t, nx, ny);

    const color = onCritPath ? brandValue('--pm-stamp') : getEdgeColor(edge.type);
    const isActive = highlighted || onCritPath;

    ctx.save();
    ctx.globalAlpha = opacity * (isActive ? 0.95 : 0.42);
    ctx.lineWidth   = isActive ? (onCritPath && !highlighted ? 2.0 : 1.8) : 1.1;

    if (isActive) {
      // Gradient stroke from source to target node color for highlighted edges
      if (!onCritPath && s.color !== t.color) {
        const grad = ctx.createLinearGradient(x1, y1, x2, y2);
        const sRgb = hexToRgb(s.color);
        const tRgb = hexToRgb(t.color);
        if (sRgb && tRgb) {
          grad.addColorStop(0, `rgba(${sRgb.r},${sRgb.g},${sRgb.b},0.9)`);
          grad.addColorStop(1, `rgba(${tRgb.r},${tRgb.g},${tRgb.b},0.9)`);
          ctx.strokeStyle = grad;
        } else {
          ctx.strokeStyle = color;
        }
      } else {
        ctx.strokeStyle = color;
      }
      ctx.shadowColor = color;
      ctx.shadowBlur = 0;
    } else {
      ctx.strokeStyle = brandValue('--pm-graphite');
    }

    // Draw straight line or quadratic bezier
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    if (isBiDir) {
      ctx.quadraticCurveTo(cpX, cpY, x2, y2);
    } else {
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();

    // Arrowhead: tangent direction at the endpoint
    if (len > 28) {
      let angle: number;
      if (isBiDir) {
        // Tangent at end of quadratic bezier: direction from CP to endpoint
        angle = Math.atan2(y2 - cpY, x2 - cpX);
      } else {
        angle = Math.atan2(dy, dx);
      }

      const aw = isBiDir ? 8 : 7;
      const aa = isBiDir ? 0.38 : 0.42;
      // Position arrowhead at the actual edge endpoint (where bezier meets target offset)
      const ax = x2;
      const ay = y2;

      ctx.fillStyle   = isActive ? color : brandValue('--pm-graphite');
      ctx.globalAlpha = opacity * (isActive ? 0.92 : 0.42);
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - aw * Math.cos(angle - aa), ay - aw * Math.sin(angle - aa));
      // Small notch for better definition on curved edges
      const notchLen = aw * 0.35;
      ctx.lineTo(ax - notchLen * Math.cos(angle), ay - notchLen * Math.sin(angle));
      ctx.lineTo(ax - aw * Math.cos(angle + aa), ay - aw * Math.sin(angle + aa));
      ctx.closePath();
      ctx.fill();
    }

    // Edge label — midpoint of the bezier curve
    if (isActive && this.scale > 0.55) {
      const mx = isBiDir ? (x1 + 2 * cpX + x2) / 4 : (x1 + x2) / 2;
      const my = isBiDir ? (y1 + 2 * cpY + y2) / 4 : (y1 + y2) / 2;
      ctx.globalAlpha = opacity;
      ctx.shadowBlur = 0;
      ctx.font        = `9px ${brandValue('--pm-font-mono')}`;
      ctx.textAlign   = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(edge.type).width + 8;
      ctx.fillStyle = brandValue('--pm-sheet');
      ctx.fillRect(mx - tw / 2, my - 7, tw, 14);
      ctx.fillStyle = brandValue('--pm-carbon');
      ctx.fillText(edge.type, mx, my);
    }

    ctx.restore();
  }

  // ── Node ───────────────────────────────────────────────────

  private drawNode(node: SimNode, opacity: number, selected: boolean, hovered: boolean): void {
    const { ctx } = this;
    const { x, y, r, color } = node;
    const prominent   = selected || hovered;
    const pulse       = selected ? (Math.sin(this.pulseT) * 0.5 + 0.5) : 0;
    const onCritPath  = this.filter.criticalPathIds.has(node.id);

    ctx.save();
    ctx.globalAlpha = opacity;

    // Critical path outer ring (gold/amber)
    if (onCritPath && !selected) {
      const cp = Math.sin(this.pulseT * 0.7) * 0.5 + 0.5;
      ctx.strokeStyle = hexAlpha(brandValue('--pm-stamp'), 0.55 + cp * 0.30);
      ctx.lineWidth   = 2.2;
      ctx.shadowColor = brandValue('--pm-stamp');
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(x, y, r + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // Outer pulse ring (selected)
    if (selected) {
      ctx.strokeStyle = hexAlpha(color, 0.28 + pulse * 0.38);
      ctx.lineWidth   = 2;
      ctx.shadowColor = color;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(x, y, r + 6 + pulse * 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    // Ambient glow on all nodes (subtle for non-selected, stronger for selected/hovered)
    ctx.shadowColor = color;
    ctx.shadowBlur = 0;

    // Solid token fills preserve the same lifecycle grammar as the item sheets.
    const status = node.status.replace(/-/g, '_');
    const lifecycle = node.lane === 'item' && (status === 'open' || status === 'in_progress' || status === 'blocked' || status === 'closed' || status === 'canceled') ? status : null;
    const nodeInk = lifecycle ? brandValue(`--pm-status-${lifecycle}-fg`) : brandValue('--pm-graphite');
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = lifecycle ? brandValue(`--pm-status-${lifecycle}-bg`) : brandValue('--pm-paper');
    ctx.fill();

    // Stroke — more vivid for all nodes
    ctx.shadowBlur = 0;
    ctx.strokeStyle = node.lane === 'item' && this.filter.colorMode === 'status'
      ? lifecycle ? brandValue(`--pm-status-${lifecycle}-border`) : brandValue('--pm-rule')
      : hexAlpha(color, selected ? 1 : hovered ? 0.92 : 0.72);
    ctx.lineWidth   = selected ? 2.2 : hovered ? 1.8 : 1.2;
    ctx.stroke();

    // Type icon or inner dot
    const abbr = node.lane === 'item' ? (TYPE_ABBR[node.type.toLowerCase()] ?? '') : '';
    const showIcon = this.scale > 0.20 || prominent;
    if (r >= 9 && showIcon && abbr) {
      const iSize = Math.max(7, Math.min(12, r * 0.62));
      ctx.font = `700 ${iSize}px ${brandValue('--pm-font-mono')}`;
      ctx.textAlign    = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowBlur = 0;
      ctx.fillStyle = nodeInk;
      ctx.globalAlpha = opacity;
      ctx.fillText(abbr, x, y);
    } else if (r >= 11 && node.lane === 'item') {
      // Fallback dot when no abbr or low zoom
      ctx.beginPath();
      ctx.arc(x, y, r * 0.25, 0, Math.PI * 2);
      ctx.fillStyle = selected ? brandValue('--pm-graphite') : hexAlpha(color, 0.55);
      ctx.fill();
    }

    // Label — always show at scale > 0.14 (was 0.32), with background pill for readability
    const showLabel = this.scale > 0.14 || prominent;
    if (showLabel) {
      const maxLen = this.scale > 0.72 ? LABEL_LENGTH : this.scale > 0.45 ? 20 : this.scale > 0.25 ? 15 : 10;
      const label  = truncate(node.label || node.id, maxLen);
      const fSize  = prominent ? Math.max(10, Math.min(13, r * 0.95)) : labelSize(r);
      const labelAlpha = 1;

      ctx.font        = `${selected ? 600 : 400} ${fSize}px ${brandValue('--pm-font-body')}`;
      ctx.textAlign   = 'center';
      ctx.textBaseline = 'top';

      const labelY  = y + r + 5;
      const textW   = ctx.measureText(label).width;
      const pillW   = textW + 8;
      const pillH   = fSize + 5;

      // Background pill for readability (skip when very faint)
      if (labelAlpha > 0.35) {
        ctx.globalAlpha = opacity;
        ctx.fillStyle   = brandValue('--pm-sheet');
        ctx.shadowBlur = 0;
        if (ctx.roundRect) {
          ctx.beginPath();
          ctx.roundRect(x - pillW / 2, labelY - 2, pillW, pillH, 3);
          ctx.fill();
        } else {
          ctx.fillRect(x - pillW / 2, labelY - 2, pillW, pillH);
        }
      }

      ctx.globalAlpha = opacity;
      ctx.shadowBlur = 0;
      ctx.shadowColor = brandValue('--pm-carbon');
      ctx.fillStyle   = selected
        ? brandValue('--pm-carbon')
        : hovered
          ? brandValue('--pm-graphite')
          : brandValue('--pm-graphite');
      ctx.fillText(label, x, labelY);
      if (lifecycle === 'canceled') {
        ctx.beginPath();
        ctx.strokeStyle = nodeInk;
        ctx.lineWidth = 1;
        ctx.moveTo(x - textW / 2, labelY + fSize / 2);
        ctx.lineTo(x + textW / 2, labelY + fSize / 2);
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = opacity;
    }

    ctx.restore();
  }

  // ── HUD (screen-space) ─────────────────────────────────────

  private drawHud(): void {
    const { ctx, w, h } = this;
    const simActive = !this.paused && this.alpha > this.ALPHA_MIN;

    ctx.save();

    // Keyboard hint (top bar, very subtle)
    if (this.nodes.length > 0) {
      ctx.globalAlpha = 0.28;
      ctx.font        = `10px ${brandValue('--pm-font-body')}`;
      ctx.fillStyle   = brandValue('--pm-graphite');
      ctx.textAlign   = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(
        'Tab: leave graph  ↑↓ or →: neighbor  Enter: open  F: fit  Esc: deselect',
        12, 10,
      );
      ctx.globalAlpha = 1;
    }

    // Sim activity dot (top-right)
    if (simActive) {
      ctx.globalAlpha = 0.7;
      ctx.fillStyle   = brandValue('--pm-stamp');
      ctx.shadowColor = brandValue('--pm-stamp');
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(w - 18, 18, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }

    // Node + edge count (bottom-left)
    const nodeCount = this.filter.visibleNodeIds
      ? `${this.filter.visibleNodeIds.size}/${this.nodes.length} nodes`
      : `${this.nodes.length} nodes · ${this.edges.length} edges`;
    ctx.globalAlpha = 0.45;
    ctx.font        = `10px ${brandValue('--pm-font-body')}`;
    ctx.fillStyle   = brandValue('--pm-graphite');
    ctx.textAlign   = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(nodeCount, 14, h - 36);
    ctx.globalAlpha = 1;

    // Zoom badge (bottom-left)
    const zoomTxt = `${Math.round(this.scale * 100)}%`;
    ctx.font       = `11px ${brandValue('--pm-font-mono')}`;
    const tw       = ctx.measureText(zoomTxt).width + 18;
    ctx.fillStyle   = brandValue('--pm-sheet');
    ctx.globalAlpha = 0.9;
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(12, h - 30, tw, 20, 4);
      ctx.fill();
    } else {
      ctx.fillRect(12, h - 30, tw, 20);
    }
    ctx.fillStyle   = brandValue('--pm-graphite');
    ctx.textAlign   = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(zoomTxt, 21, h - 20);
    ctx.globalAlpha = 1;

    ctx.restore();
  }

  // ── Tooltip (DOM) ──────────────────────────────────────────

  private renderTooltip(): void {
    const edge = this.hoveredEdge;
    const node = this.hoveredId ? this.nodeMap.get(this.hoveredId) : null;
    if ((!edge && (!node || node.id === this.filter.selectedId))) {
      this.hideTooltip();
      return;
    }

    let tt = document.getElementById('gc-tooltip');
    if (!tt) {
      tt = document.createElement('div');
      tt.id = 'gc-tooltip';
      // Tooltips render item titles and ids (private data) and live directly
      // on <body>, outside the blocked #main-app region.
      tt.setAttribute('data-umami-block', '');
      tt.style.cssText = [
        'position:fixed',
        'z-index:9999',
        'pointer-events:none',
        'background:var(--pm-sheet)',
        'border:1px solid var(--pm-graphite)',
        'border-radius:var(--pm-radius)',
        'padding:10px 14px',
        'font-family:var(--pm-font-body)',
        'font-size:12px',
        'color:var(--pm-carbon)',
        'max-width:240px',
        'backdrop-filter:blur(12px)',
        'box-shadow:none',
        'transition:opacity 0.1s ease',
        'line-height:1.5',
      ].join(';');
      document.body.appendChild(tt);
    }

    const tooltipData = edge ? {
      kind: 'edge' as const,
      edge,
      fromNode: this.nodeMap.get(edge.source.id),
      toNode: this.nodeMap.get(edge.target.id),
    } : {
      kind: 'node' as const,
      node,
    };

    if (tooltipData.kind === 'edge') {
      const fromName = tooltipData.fromNode?.label || tooltipData.fromNode?.id || tooltipData.edge.source.id;
      const toName = tooltipData.toNode?.label || tooltipData.toNode?.id || tooltipData.edge.target.id;
      const directionText = `${escHtml(fromName)} → ${escHtml(toName)}`;

      tt.innerHTML = `
        <div style="font-weight:600;font-size:13px;margin-bottom:6px;color:var(--pm-carbon);word-break:break-all;display:flex;align-items:center;gap:7px;">
          <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${getEdgeColor(tooltipData.edge.type)};flex-shrink:0;box-shadow:0 0 6px ${getEdgeColor(tooltipData.edge.type)}"></span>
          Relationship
        </div>
        <div style="color:var(--pm-graphite);font-size:10px;letter-spacing:0.02em;font-family:var(--pm-font-mono);margin-bottom:6px;">${tooltipData.edge.type}</div>
        <div style="font-size:11px;line-height:1.4;color:var(--pm-carbon);"><strong style="color:var(--pm-graphite)">From:</strong> ${directionText}</div>
        <div style="margin-top:4px;padding-top:7px;border-top:1px solid var(--pm-graphite);color:var(--pm-graphite);font-size:10px;">
          Right-click for actions
        </div>
      `;
    } else {
      const n = tooltipData.node;
      if (!n) { return; }

      const degText   = `${n.degree} link${n.degree !== 1 ? 's' : ''}`;
      const laneLabel = n.lane === 'facet' ? 'Metadata' : n.lane === 'external' ? 'External' : 'Item';
      const tags      = n.tags ?? [];
      const tagHtml   = tags.length > 0
        ? `<div style="margin-top:7px;display:flex;flex-wrap:wrap;gap:3px;">${
            tags.slice(0, 6).map((t) => {
              const tc = this.tagColorMap.get(t) ?? brandValue('--pm-graphite');
              return `<span style="font-size:9px;padding:1px 5px;border-radius:8px;background:${hexAlpha(tc, 0.18)};color:${tc};border:1px solid ${hexAlpha(tc, 0.35)}">#${escHtml(t)}</span>`;
            }).join('')
          }</div>` : '';

      tt.innerHTML = `
        <div style="font-weight:600;font-size:13px;margin-bottom:5px;color:var(--pm-carbon);word-break:break-all;display:flex;align-items:center;gap:7px;">
          <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${n.color};flex-shrink:0;box-shadow:0 0 6px ${n.color}"></span>
          ${escHtml(n.label || n.id)}
        </div>
        <div style="color:var(--pm-graphite);font-size:10px;font-family:var(--pm-font-mono);margin-bottom:8px;word-break:break-all;">${escHtml(n.id)}</div>
        <div style="display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:11px;">
          <span style="color:var(--pm-graphite);">Type</span><span>${escHtml(n.type)}</span>
          <span style="color:var(--pm-graphite);">Status</span><span style="color:${n.color};">${escHtml(n.status)}</span>
          ${n.priority !== undefined && n.priority !== null ? `<span style="color:var(--pm-graphite);">Priority</span><span>${escHtml(String(n.priority))}</span>` : ''}
          ${n.assignee ? `<span style="color:var(--pm-graphite);">Assignee</span><span>${escHtml(n.assignee)}</span>` : ''}
          <span style="color:var(--pm-graphite);">Lane</span><span>${escHtml(laneLabel)}</span>
          <span style="color:var(--pm-graphite);">Links</span><span>${escHtml(degText)}</span>
        </div>
        ${tagHtml}
        <div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--pm-graphite);color:var(--pm-graphite);font-size:10px;">
          Click to select · Double-click to open
        </div>
      `;
    }
    tt.style.display = 'block';
    tt.style.opacity = '1';

    // Position near cursor / node
    const rect = this.canvas.getBoundingClientRect();
    let rawX: number, rawY: number;
    if (tooltipData.kind === 'node' && tooltipData.node) {
      rawX = tooltipData.node.x; rawY = tooltipData.node.y;
    } else if (tooltipData.kind === 'edge' && tooltipData.fromNode && tooltipData.toNode) {
      rawX = (tooltipData.fromNode.x + tooltipData.toNode.x) / 2;
      rawY = (tooltipData.fromNode.y + tooltipData.toNode.y) / 2;
    } else {
      rawX = 0; rawY = 0;
    }
    const sx   = rawX * this.scale + this.tx + rect.left;
    const sy   = rawY * this.scale + this.ty + rect.top;
    const ttW  = 250;
    const left = Math.min(sx + 18, window.innerWidth - ttW - 10);
    const top  = Math.max(sy - 70, 8);
    tt.style.left = `${left}px`;
    tt.style.top  = `${top}px`;
  }

  private hideTooltip(): void {
    const tt = document.getElementById('gc-tooltip');
    if (tt) tt.style.opacity = '0';
  }

  // ── Camera ─────────────────────────────────────────────────

  private zoom(delta: number, px: number, py: number): void {
    const factor   = delta > 0 ? 1.11 : 1 / 1.11;
    const newScale = Math.max(0.04, Math.min(6, this.scale * factor));
    this.tx    = px - (px - this.tx) * (newScale / this.scale);
    this.ty    = py - (py - this.ty) * (newScale / this.scale);
    this.scale = newScale;
    this.takeView();
  }

  private toWorld(px: number, py: number): [number, number] {
    return [(px - this.tx) / this.scale, (py - this.ty) / this.scale];
  }

  private hitTest(wx: number, wy: number): SimNode | null {
    const vis = this.filter.visibleNodeIds;
    // Use spatial grid for O(1) cell lookup
    const cs = this.gridCellSize;
    const cx = Math.floor((wx - this.gridOriginX) / cs);
    const cy = Math.floor((wy - this.gridOriginY) / cs);
    // Check this cell and immediate neighbors
    let best: SimNode | null = null;
    let bestDist = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = this.gridCells.get((cx + dx) * 10000 + (cy + dy));
        if (!cell) continue;
        for (const nd of cell) {
          if (vis && !vis.has(nd.id)) continue;
          const ddx = wx - nd.x;
          const ddy = wy - nd.y;
          const hitR = (nd.r + 6);
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 <= hitR * hitR && d2 < bestDist) {
            best = nd;
            bestDist = d2;
          }
        }
      }
    }
    return best;
  }

  // ── Events ─────────────────────────────────────────────────

  private getPos(e: MouseEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private bindEvents(): void {
    const sig = { signal: this.abortCtrl.signal };

    this.canvas.addEventListener('mousedown',   (e) => this.onMouseDown(e),  sig);
    window.addEventListener('mousemove',         (e) => this.onMouseMove(e),  sig);
    window.addEventListener('mouseup',           (e) => this.onMouseUp(e),    sig);
    this.canvas.addEventListener('wheel',        (e) => this.onWheel(e),      { ...sig, passive: false });
    this.canvas.addEventListener('dblclick',     (e) => this.onDblClick(e),   sig);
    this.canvas.addEventListener('keydown',      (e) => this.onKeyDown(e),    sig);
    this.canvas.addEventListener('mouseleave',   () => { this.hideTooltip(); this.hoveredId = null; }, sig);
    this.canvas.addEventListener('contextmenu',  (e) => this.onCtxMenu(e),    sig);

    this.canvas.addEventListener('touchstart', (e) => this.onTouchStart(e), { ...sig, passive: false });
    this.canvas.addEventListener('touchmove',  (e) => this.onTouchMove(e),  { ...sig, passive: false });
    this.canvas.addEventListener('touchend',   (e) => this.onTouchEnd(e),   { ...sig, passive: false });
  }

  private onCtxMenu(e: MouseEvent): void {
    e.preventDefault();
    const { x, y } = this.getPos(e);
    const [wx, wy] = this.toWorld(x, y);
    const hit = this.hitTest(wx, wy);
    if (!hit) return;
    this.canvas.focus();
    this.onContextMenu(hit.id, e.clientX, e.clientY);
  }

  private onKeyDown(e: KeyboardEvent): void {
    switch (e.key) {
      case 'Tab':
        // Native Tab leaves the canvas; arrow keys navigate graph nodes.
        return;
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault();
        this.navigateToNeighbor('first-neighbor');
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault();
        this.navigateToNeighbor('prev');
        break;
      case 'Escape':
        if (this.filter.selectedId) {
          this.filter    = { ...this.filter, selectedId: null };
          this.particles = [];
          this.onSelectNode(null);
        }
        break;
      case 'Enter':
        if (this.filter.selectedId) {
          this.onOpenNode(this.filter.selectedId);
        }
        break;
      case 'f':
      case 'F':
        this.fitView();
        break;
    }
  }

  /** Initiates a pointer drag at the given canvas coordinates: records the start position, performs a hit test, and begins either a node drag or canvas pan. */
  private beginPointerDrag(x: number, y: number, setCursor: boolean): void {
    this.lastX = x; this.lastY = y;
    this.downX = x; this.downY = y;
    this.hasMoved = false;
    const [wx, wy] = this.toWorld(x, y);
    const hit = this.hitTest(wx, wy);
    if (hit) {
      this.cancelSettle();
      this.isDraggingNode = true;
      this.dragNode = hit;
      hit.fx = hit.x;
      hit.fy = hit.y;
      if (setCursor) this.canvas.style.cursor = 'grabbing';
    } else {
      this.isDraggingCanvas = true;
      if (setCursor) this.canvas.style.cursor = 'grabbing';
    }
  }

  /** Returns the canvas-relative coordinates of the first touch, or null when there is not exactly one active touch. */
  private firstTouchPos(e: TouchEvent): { x: number; y: number } | null {
    if (e.touches.length !== 1) return null;
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.touches[0].clientX - rect.left, y: e.touches[0].clientY - rect.top };
  }

  /** Handles a pointer move during an active drag: updates hasMoved, drags the grabbed node or pans the canvas, and returns true when a drag consumed the event. */
  private handleDragMove(x: number, y: number, dx: number, dy: number, moveThreshold: number, clearFlyOnNode: boolean): boolean {
    if (Math.abs(x - this.downX) > moveThreshold || Math.abs(y - this.downY) > moveThreshold) this.hasMoved = true;
    if (this.isDraggingNode && this.dragNode) {
      const [wx, wy] = this.toWorld(x, y);
      this.dragNode.fx = wx;
      this.dragNode.fy = wy;
      this.dragNode.x = wx;
      this.dragNode.y = wy;
      this.dragNode.vx = 0;
      this.dragNode.vy = 0;
      if (clearFlyOnNode) this.flyTarget = null;
      return true;
    }
    if (this.isDraggingCanvas) {
      this.tx += dx;
      this.ty += dy;
      this.takeView();
      return true;
    }
    return false;
  }

  /** Ends a node drag gesture: if the pointer did not move, toggles selection and flies to the node, then clears the drag state. Returns true when a node drag was in progress. */
  private endNodeDrag(): boolean {
    if (!this.isDraggingNode || !this.dragNode) return false;
    if (!this.hasMoved) {
      const id     = this.dragNode.id;
      const newSel = this.filter.selectedId === id ? null : id;
      this.filter  = { ...this.filter, selectedId: newSel };
      this.particles = [];
      this.lastParticleSpawn = 0;
      this.onSelectNode(newSel);
      if (newSel) this.flyTo(this.dragNode);
    }
    this.dragNode.fx = null;
    this.dragNode.fy = null;
    this.dragNode    = null;
    return true;
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    this.canvas.focus();
    const { x, y } = this.getPos(e);
    this.beginPointerDrag(x, y, true);
  }

  private onMouseMove(e: MouseEvent): void {
    const r  = this.canvas.getBoundingClientRect();
    const x  = e.clientX - r.left;
    const y  = e.clientY - r.top;
    const dx = x - this.lastX;
    const dy = y - this.lastY;

    if (!this.handleDragMove(x, y, dx, dy, 3, true)) {
      const [wx, wy]  = this.toWorld(x, y);
      const hit       = this.hitTest(wx, wy);
      const newHov    = hit?.id ?? null;
      if (newHov !== this.hoveredId) {
        this.hoveredId = newHov;
        this.canvas.style.cursor = newHov ? 'pointer' : 'grab';
        if (!newHov) this.hideTooltip();
      }
    }

    this.lastX = x;
    this.lastY = y;
  }

  private onMouseUp(e: MouseEvent): void {
    if (e.button !== 0) return;

    if (this.endNodeDrag()) {
      this.isDraggingNode = false;
    } else if (this.isDraggingCanvas) {
      this.isDraggingCanvas = false;
      if (!this.hasMoved && this.filter.selectedId) {
        this.filter    = { ...this.filter, selectedId: null };
        this.particles = [];
        this.onSelectNode(null);
      }
    }

    this.canvas.style.cursor = this.hoveredId ? 'pointer' : 'grab';
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const { x, y } = this.getPos(e);
    const delta    = e.deltaMode === 1 ? -e.deltaY * 20 : -e.deltaY;
    this.zoom(delta, x, y);
  }

  private onDblClick(e: MouseEvent): void {
    const { x, y } = this.getPos(e);
    const [wx, wy] = this.toWorld(x, y);
    const hit = this.hitTest(wx, wy);
    if (hit) this.onOpenNode(hit.id);
  }

  private onTouchStart(e: TouchEvent): void {
    e.preventDefault();
    const pos = this.firstTouchPos(e);
    if (pos) {
      this.beginPointerDrag(pos.x, pos.y, false);
    } else if (e.touches.length === 2) {
      const rect = this.canvas.getBoundingClientRect();
      this.isDraggingNode = false;
      this.isDraggingCanvas = false;
      if (this.dragNode) { this.dragNode.fx = null; this.dragNode.fy = null; this.dragNode = null; }
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      this.touchDist = Math.sqrt(dx * dx + dy * dy);
      this.touchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      this.touchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
    }
  }

  private onTouchMove(e: TouchEvent): void {
    e.preventDefault();
    const pos = this.firstTouchPos(e);
    if (pos) {
      const { x, y } = pos;
      const dx = x - this.lastX;
      const dy = y - this.lastY;
      this.handleDragMove(x, y, dx, dy, 5, false);
      this.lastX = x;
      this.lastY = y;
    } else if (e.touches.length === 2) {
      const rect = this.canvas.getBoundingClientRect();
      const dx   = e.touches[0].clientX - e.touches[1].clientX;
      const dy   = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      this.zoom((dist - this.touchDist) * 0.6, midX, midY);
      this.tx += midX - this.touchMidX;
      this.ty += midY - this.touchMidY;
      this.touchDist = dist;
      this.touchMidX = midX;
      this.touchMidY = midY;
      this.takeView();
    }
  }

  private onTouchEnd(e: TouchEvent): void {
    e.preventDefault();
    if (e.touches.length === 0) {
      this.endNodeDrag();
      this.isDraggingNode   = false;
      this.isDraggingCanvas = false;
    }
  }

  // ── Resize ─────────────────────────────────────────────────

  private onResize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.w = rect.width;
    this.h = rect.height;
    this.canvas.width  = rect.width  * this.dpr;
    this.canvas.height = rect.height * this.dpr;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // ── RAF loop ───────────────────────────────────────────────

  private startLoop(): void {
    let last = performance.now();
    const loop = (now: number) => {
      if (this.destroyed) return;
      const dt = Math.min(now - last, 80);
      last = now;
      this.tick(dt);
      this.advanceFly();
      this.draw();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }
}
