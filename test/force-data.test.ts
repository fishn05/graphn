import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createForceData, sameTopology } from '../src/graph/rendering/force-data.ts'
import { createCentroidGravity } from '../src/graph/rendering/force-2d.ts'
import { addEdge, addNode, deleteNode, renameNode, setEdgeWeight } from '../src/graph/model/graph-editing.ts'
import { demoGraph } from '../src/graph/model/graph.ts'

test('force-graph gets its own mutable nodes and links, not the weighted model', () => {
  const original = structuredClone(demoGraph)
  const { nodes, links } = createForceData(demoGraph)
  assert.deepEqual(links, demoGraph.edges)
  assert.deepEqual(nodes.map(({ id }) => id), demoGraph.nodes.map(({ id }) => id))
  assert.notEqual(nodes[0], demoGraph.nodes[0])
  assert.notEqual(links[0], demoGraph.edges[0])

  // The engine resolves endpoint IDs to node objects and mutates coordinates during drag.
  links[0].source = nodes[0]
  links[0].target = nodes[1]
  nodes[0].x += 50
  nodes[0].fx = nodes[0].x
  assert.deepEqual(demoGraph, original)
})

test('reset builds fresh deterministic starting positions with no fixed nodes', () => {
  const initial = createForceData(demoGraph)
  const session = createForceData(demoGraph)
  session.nodes[0].x = 500
  session.nodes[0].fx = 500
  session.nodes[0].fy = 20
  session.links[0].source = session.nodes[0]

  const reset = createForceData(demoGraph)
  assert.deepEqual(reset, initial)
  assert.ok(reset.nodes.every((node) => !('fx' in node) && !('fy' in node)))
  assert.ok(reset.links.every((link) => typeof link.source === 'string' && typeof link.target === 'string'))
})

test('topology edits reuse live nodes and put new nodes at the requested world position', () => {
  const before = createForceData(demoGraph)
  before.nodes[0].x = 401
  before.nodes[0].vx = -7
  before.links[0].source = before.nodes[0]
  const expanded = addNode(demoGraph)
  const id = expanded.nodes.at(-1)!.id
  const connected = addEdge(expanded, 'a', id, -2)!
  const next = createForceData(connected, before, { id, x: -38, y: 88 })

  assert.equal(next.nodes[0], before.nodes[0])
  assert.equal(next.nodes[0].x, 401)
  assert.equal(next.nodes[0].vx, -7)
  assert.deepEqual(next.nodes.at(-1), { ...expanded.nodes.at(-1), x: -38, y: 88 })
  assert.deepEqual(next.links.at(-1), connected.edges.at(-1))
  assert.equal(next.links[0].source, 'a')

  const pruned = createForceData(deleteNode(connected, 'a')!, next)
  assert.equal(pruned.nodes[0], before.nodes[1])
  assert.ok(!pruned.links.some((link) => link.source === 'a' || link.target === 'a'))
})

test('3D data starts with depth and preserves a newly placed node’s world coordinates', () => {
  const initial = createForceData(demoGraph, undefined, null, 3)
  assert.ok(initial.nodes.some(({ z }) => z! > 0))
  assert.ok(initial.nodes.some(({ z }) => z! < 0))
  assert.ok(createForceData(demoGraph).nodes.every(({ z }) => z === undefined))

  const expanded = addNode(demoGraph)
  const node = expanded.nodes.at(-1)!
  const next = createForceData(expanded, initial, { id: node.id, x: 12, y: -6, z: 25 }, 3)
  assert.equal(next.nodes[0], initial.nodes[0])
  assert.deepEqual(next.nodes.at(-1), { ...node, x: 12, y: -6, z: 25 })
})

test('weight and label edits do not require the force engine to reload topology', () => {
  assert.ok(sameTopology(demoGraph, setEdgeWeight(demoGraph, 'ab', 0)!))
  assert.ok(sameTopology(demoGraph, renameNode(demoGraph, 'a', 'Start')!))
  assert.ok(!sameTopology(demoGraph, addNode(demoGraph)))
  assert.ok(!sameTopology(demoGraph, addEdge(demoGraph, 'a', 'd', 0)!))
})

test('centroid gravity pulls disconnected nodes toward their shared center without net drift', () => {
  const nodes = [
    { x: 100, y: 200, z: -50, vx: 0, vy: 0, vz: 0 },
    { x: 500, y: 200, z: 150, vx: 0, vy: 0, vz: 0 },
  ]
  const gravity2D = createCentroidGravity(0.05, 2)
  gravity2D.initialize(nodes)
  gravity2D(1)
  assert.equal(nodes[0].vx, 10)
  assert.equal(nodes[1].vx, -10)
  assert.equal(nodes[0].vy, 0)
  assert.equal(nodes[1].vy, 0)
  assert.equal(nodes[0].vz, 0)
  assert.equal(nodes[0].vx + nodes[1].vx, 0)

  const gravity3D = createCentroidGravity(0.05, 3)
  gravity3D.initialize(nodes)
  gravity3D(0.5)
  assert.equal(nodes[0].vz, 2.5)
  assert.equal(nodes[1].vz, -2.5)
  assert.equal(nodes[0].vz + nodes[1].vz, 0)
})
