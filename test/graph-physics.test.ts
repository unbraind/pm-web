import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeRoom, separateLabels, settle, tickPhysics } from '../public/src/views/graph-physics.js';
import type { PhysicsNode } from '../public/src/views/graph-physics.ts';
import { graphFixture } from '../scripts/graph-scale-fixture.ts';

/** Independent pairwise reference for the original repulsion law, without springs. */
function reference(nodes: PhysicsNode[], strength: number): void {
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j];
    const dx = b.x - a.x || .01, dy = b.y - a.y || .01;
    const d2 = dx * dx + dy * dy;
    if (d2 < .01) continue;
    const force = strength / d2, distance = Math.sqrt(d2);
    const fx = dx / distance * force, fy = dy / distance * force;
    a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
  }
}

/** Observe actual distance evaluations in the public tick, including a behavioral revert. */
function forceWork(count: number): number {
  const fixture = graphFixture(count);
  const sqrt = Math.sqrt;
  let calls = 0;
  Math.sqrt = (value: number): number => { calls++; return sqrt(value); };
  try { tickPhysics(fixture.nodes, [], fixture.params, new Set(), .3); }
  finally { Math.sqrt = sqrt; }
  return calls;
}

test('repulsion work stays sub-quadratic when the graph grows fourfold', () => {
  const small = forceWork(1000), large = forceWork(4000);
  assert.ok(large < small * 7, `${small} -> ${large} distance evaluations must grow below 7x`);
  assert.ok(large < 4000 * 4000 / 12, 'distant cells must replace most pairwise evaluations');
});

test('spatial forces preserve small layouts and approximate large forces within 5% RMS', () => {
  for (const count of [2, 32, 64, 500, 2000]) {
    const fixture = graphFixture(count);
    const exact = structuredClone(fixture.nodes);
    reference(exact, 600);
    tickPhysics(fixture.nodes, [], { ...fixture.params, centerForce: 0 }, new Set(), .3);
    let error = 0, signal = 0;
    for (const [i, node] of fixture.nodes.entries()) {
      error += (node.vx / .56 - exact[i].vx) ** 2 + (node.vy / .56 - exact[i].vy) ** 2;
      signal += exact[i].vx ** 2 + exact[i].vy ** 2;
    }
    assert.ok(Math.sqrt(error / signal) < (count <= 512 ? 1e-12 : .05), `force quality at ${count} nodes: ${Math.sqrt(error / signal)}`);
  }
});

test('settling is deterministic, finite and respects fixed coordinates, facets and tags', () => {
  const fixture = graphFixture(500, 'clusters');
  fixture.nodes[0].fx = 12; fixture.nodes[0].fy = -34;
  fixture.nodes[1].lane = 'facet';
  for (const node of fixture.nodes) node.tags = ['group'];
  const copy = structuredClone(fixture);
  for (const request of [fixture, copy]) {
    let alpha = .3;
    for (let step = 0; step < 180; step++) alpha = tickPhysics(request.nodes, request.edges, request.params, new Set(['group']), alpha);
    assert.equal(request.nodes[0].x, 12); assert.equal(request.nodes[0].y, -34);
    assert.ok(request.nodes.every(node => [node.x, node.y, node.vx, node.vy].every(Number.isFinite)));
    assert.ok(alpha < .01);
  }
  assert.deepEqual(fixture.nodes, copy.nodes);
});

test('coincident, collinear, empty and singleton graphs terminate without self-force', () => {
  for (const count of [0, 1, 65, 2000]) {
    const fixture = graphFixture(count);
    for (const node of fixture.nodes) { node.x = 0; node.y = 0; }
    tickPhysics(fixture.nodes, [], fixture.params, new Set(), .3);
    assert.ok(fixture.nodes.every(node => node.x === 0 && node.y === 0));
    for (const [i, node] of fixture.nodes.entries()) node.x = i;
    tickPhysics(fixture.nodes, [], fixture.params, new Set(), .3);
    assert.ok(fixture.nodes.every(node => [node.x, node.y].every(Number.isFinite)));
  }
});

/** Pairs of nodes whose room, with the label, overlaps. */
function overlaps(nodes: PhysicsNode[], length?: number): string[] {
  return nodes.flatMap((a, i) => nodes.slice(i + 1).filter(b => {
    const [first, second] = [nodeRoom(a, length), nodeRoom(b, length)];
    return Math.abs(b.x - a.x) < first.half + second.half - 0.1 && b.y - second.above < a.y + first.below - 0.1 && a.y - first.above < b.y + second.below - 0.1;
  }).map(b => `${a.id}/${b.id}`));
}

test('the settled layout of a small project keeps every label free', () => {
  for (const [count, shape] of [[8, 'chain'], [25, 'clusters'], [60, 'clusters'], [60, 'chain']] as const) {
    const fixture = graphFixture(count, shape);
    for (const [index, node] of fixture.nodes.entries()) { node.label = `${index} Remind people to water their plants`; node.r = 10 + index % 12; }
    const before = structuredClone(fixture);
    let alpha = .3;
    for (let step = 0; step < 180; step++) alpha = tickPhysics(before.nodes, before.edges, before.params, new Set(), alpha);
    assert.notDeepEqual(overlaps(before.nodes), [], `${count}: the forces alone let labels overlap`);
    const placed = settle(fixture);
    assert.deepEqual(placed.map(({ x, y }) => [x, y]), fixture.nodes.map(({ x, y }) => [x, y]));
    assert.deepEqual(overlaps(fixture.nodes), [], String(count));
    assert.ok(placed.every(position => Object.values(position).every(Number.isFinite)));
  }
});

test('making room moves no pinned node, ends for nodes in one place and leaves large graphs alone', () => {
  const { nodes } = graphFixture(6);
  for (const node of nodes) { node.x = 0; node.y = 0; node.r = 12; node.label = 'A label'; }
  nodes[0].fx = nodes[0].fy = nodes[1].fx = nodes[1].fy = 0;
  separateLabels(nodes);
  assert.deepEqual([nodes[0].x, nodes[0].y, nodes[1].x, nodes[1].y], [0, 0, 0, 0]);
  assert.deepEqual(overlaps(nodes), [`${nodes[0].id}/${nodes[1].id}`], 'only the two pinned nodes still overlap');
  const large = graphFixture(2000).nodes;
  const before = structuredClone(large);
  separateLabels(large);
  assert.deepEqual(large, before);
});

test('a node caught between two pinned ones gets out, and wide scripts get their room', () => {
  const { nodes } = graphFixture(3);
  for (const [index, y] of [0, 70, 35].entries()) Object.assign(nodes[index], { x: 0, y, r: 12, label: 'Caught in the middle' });
  for (const node of nodes.slice(0, 2)) { node.fx = node.x; node.fy = node.y; }
  separateLabels(nodes);
  assert.deepEqual(overlaps(nodes), []);
  assert.deepEqual([nodes[0].y, nodes[1].y], [0, 70]);
  const four = graphFixture(4).nodes;
  for (const [index, [x, y]] of [[-18, 124], [107, 178], [150, 110], [121, 196]].entries()) Object.assign(four[index], { x, y, r: 12, label: 'Title example', ...(index === 1 ? {} : { fx: x, fy: y }) });
  separateLabels(four);
  assert.deepEqual(overlaps(four).filter(pair => pair.includes(four[1].id)), []);
  const room = (label: string): number => nodeRoom({ id: 'a', r: 12, label }).half * 2;
  assert.ok(room('\u63d0\u9192\u4eba\u4eec\u6d47\u82b1'.repeat(5)) > 28 * 10, 'a Chinese label of 28 characters is about 290 wide');
  assert.ok(room('a'.repeat(28)) < 200);
});

test('a project of up to 150 nodes keeps the beginning of every label free', () => {
  for (const shape of ['chain', 'clusters'] as const) {
    const fixture = graphFixture(150, shape);
    for (const [index, node] of fixture.nodes.entries()) node.label = `${index} Remind people to water their plants`;
    settle(fixture);
    assert.deepEqual(overlaps(fixture.nodes, 15), [], shape);
  }
});
