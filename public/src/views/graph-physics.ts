import type { CanvasNode } from './graph-canvas.js';
import { repelNodes } from './graph-repulsion.js';

/** Mutable physics position, copied to a worker so the visible graph stays static. */
export interface PhysicsNode extends CanvasNode { x: number; y: number; r: number; vx: number; vy: number; fx: number | null; fy: number | null }
/** Spring endpoints share the copied node identities. */
export interface PhysicsEdge { source: PhysicsNode; target: PhysicsNode }
/** Current control values used by both frame physics and background settling. */
export interface PhysicsParams { repulsion: number; facetDistance: number; linkDistance: number; linkStrength: number; centerForce: number }
/** One self-contained request to compute the existing 180-step force layout. */
export interface SettleRequest { nodes: PhysicsNode[]; edges: PhysicsEdge[]; params: PhysicsParams; tags: string[] }

/** Advance shared force physics with spatial repulsion, returning the cooled alpha. */
export function tickPhysics(nodes: PhysicsNode[], edges: PhysicsEdge[], params: PhysicsParams, tagColors: Set<string>, a: number): number {
    repelNodes(nodes, params.repulsion * a);

    // Spring forces
    for (const e of edges) {
      const { source: s, target: t } = e;
      const dx = t.x - s.x || 0.01;
      const dy = t.y - s.y || 0.01;
      const d  = Math.sqrt(dx * dx + dy * dy);
      const restLen = (s.lane === 'facet' || t.lane === 'facet')
        ? params.facetDistance
        : params.linkDistance;
      const f  = (d - restLen) * params.linkStrength * a;
      const nx = dx / d;
      const ny = dy / d;
      s.vx += nx * f; s.vy += ny * f;
      t.vx -= nx * f; t.vy -= ny * f;
    }

    // Center gravity
    for (const nd of nodes) {
      nd.vx -= nd.x * params.centerForce * a;
      nd.vy -= nd.y * params.centerForce * a;
    }

    // Tag centroid grouping — nodes sharing a tag gently attract each other
    if (tagColors.size > 0) {
      const tagCent = new Map<string, { x: number; y: number; count: number }>();
      for (const nd of nodes) {
        for (const t of nd.tags ?? []) {
          if (!tagColors.has(t)) continue;
          let c = tagCent.get(t);
          if (!c) { c = { x: 0, y: 0, count: 0 }; tagCent.set(t, c); }
          c.x += nd.x; c.y += nd.y; c.count++;
          break;
        }
      }
      const cs = 0.004 * a;
      for (const nd of nodes) {
        for (const t of nd.tags ?? []) {
          if (!tagColors.has(t)) continue;
          const c = tagCent.get(t);
          if (c && c.count >= 2) {
            nd.vx += (c.x / c.count - nd.x) * cs;
            nd.vy += (c.y / c.count - nd.y) * cs;
          }
          break;
        }
      }
    }

    // Integrate
    for (const nd of nodes) {
      nd.vx *= 0.56;
      nd.vy *= 0.56;
      if (nd.fx !== null) { nd.x = nd.fx; nd.vx = 0; }
      else nd.x += nd.vx;
      if (nd.fy !== null) { nd.y = nd.fy; nd.vy = 0; }
      else nd.y += nd.vy;
    }

    return a * .98;

}

/** Most characters of a label on the canvas. */
export const LABEL_LENGTH = 28;
/** Up to this many nodes fit on a screen with whole labels; up to the second number with the beginning of each. */
const WHOLE_LABELS = 60, SHORT_LABELS = 150;

/** Returns the font size of the label below a node. */
export function labelSize(radius: number): number {
  return Math.max(9, Math.min(12, radius * 0.85));
}

/** Returns the room that a node takes with the label below it, as half its width and its reach above and below the centre. */
export function nodeRoom(node: Pick<PhysicsNode, 'r' | 'label' | 'id'>, length = LABEL_LENGTH): { half: number; above: number; below: number } {
  const size = labelSize(node.r);
  // A worker cannot measure text. A letter of the body font is a little more than half as wide as it is high, and a
  // character of a script such as Chinese, or an emoji, is as wide as it is high.
  const letters = [...(node.label || node.id)].slice(0, length).reduce((sum, letter) => sum + (letter >= '\u1100' ? 1.05 : 0.56), 0);
  const text = letters * size + 8;
  return { half: Math.max(node.r, text / 2) + 3, above: node.r + 3, below: node.r + size + 11 };
}

/** Moves nodes apart until no label covers another node or label. A node that the reader has pinned stays where it is. */
export function separateLabels(nodes: PhysicsNode[]): void {
  if (nodes.length > SHORT_LABELS) return;
  const rooms = nodes.map(node => nodeRoom(node, nodes.length > WHOLE_LABELS ? 15 : LABEL_LENGTH));
  /** Returns how far two nodes reach into each other, sideways and in height, as a part of their room; null if they do not. */
  const clash = (i: number, j: number): { wide: number; high: number; width: number; height: number } | null => {
    const [a, b] = [nodes[i], nodes[j]];
    const width = rooms[i].half + rooms[j].half, height = b.y >= a.y ? rooms[i].below + rooms[j].above : rooms[j].below + rooms[i].above;
    const wide = width - Math.abs(b.x - a.x), high = height - Math.abs(b.y - a.y);
    return wide > 0.01 && high > 0.01 ? { wide, high, width, height } : null;
  };
  for (let round = 0, moved = true; moved && round < 200; round++) {
    moved = false;
    // Dense groups push each other back and forth, so the whole layout grows a little when that goes on.
    if (round % 20 === 19) for (const node of nodes) if (node.fx === null) { node.x *= 1.1; node.y *= 1.1; }
    for (const [i, a] of nodes.entries()) for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const free = Number(a.fx === null) + Number(b.fx === null);
      const both = free === 0 ? null : clash(i, j);
      if (both === null) continue;
      moved = true;
      // Measured in its own room, a pair moves on in the direction in which it lies already, so the layout keeps its shape.
      const [axis, step] = both.high / both.height <= both.wide / both.width ? ['y' as const, b.y >= a.y ? both.high : -both.high] : ['x' as const, b.x >= a.x ? both.wide : -both.wide];
      if (a.fx === null) a[axis] -= step / free;
      if (b.fx === null) b[axis] += step / free;
    }
  }
  // Pinned nodes can hold another one between them. It takes the first free place on a spiral around its own.
  for (const [i, node] of nodes.entries()) {
    const { x, y } = node;
    for (let turn = 1; node.fx === null && turn < 5000 && nodes.some((_, j) => j !== i && clash(i, j)); turn++) {
      node.x = x + Math.cos(turn / 2) * turn * 2;
      node.y = y + Math.sin(turn / 2) * turn;
    }
  }
}

/** Computes the layout of a request: 180 steps of the forces, then room for the labels. */
export function settle({ nodes, edges, params, tags }: SettleRequest): { x: number; y: number; vx: number; vy: number }[] {
  const tagColors = new Set(tags);
  let alpha = .3;
  for (let step = 0; step < 180; step++) alpha = tickPhysics(nodes, edges, params, tagColors, alpha);
  separateLabels(nodes);
  return nodes.map(({ x, y, vx, vy }) => ({ x, y, vx, vy }));
}
