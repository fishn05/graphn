import type ForceGraph from 'force-graph'
import type { ForceLink, ForceNode } from './force-data'

export const CHARGE_STRENGTH = -260
export const CHARGE_DISTANCE_MAX = 350
export const GRAVITY_STRENGTH = 0.04

type GravityNode = {
  x?: number
  y?: number
  z?: number
  vx?: number
  vy?: number
  vz?: number
}

/** Pulls nodes gently toward their live centroid so disconnected components stay nearby without anchoring to the origin. */
export function createCentroidGravity<N extends GravityNode>(strength = GRAVITY_STRENGTH, dimensions: 2 | 3 = 2) {
  let nodes: N[] = []
  const force = (alpha: number) => {
    if (nodes.length < 2) return
    let cx = 0
    let cy = 0
    let cz = 0
    for (const node of nodes) {
      cx += node.x ?? 0
      cy += node.y ?? 0
      if (dimensions === 3) cz += node.z ?? 0
    }
    cx /= nodes.length
    cy /= nodes.length
    cz /= nodes.length
    const pull = strength * alpha
    for (const node of nodes) {
      node.vx = (node.vx ?? 0) + (cx - (node.x ?? 0)) * pull
      node.vy = (node.vy ?? 0) + (cy - (node.y ?? 0)) * pull
      if (dimensions === 3) node.vz = (node.vz ?? 0) + (cz - (node.z ?? 0)) * pull
    }
  }
  force.initialize = (next: N[]) => { nodes = next }
  return force
}

export function configure2DPhysics(view: ForceGraph<ForceNode, ForceLink>) {
  view
    // A nonzero alpha floor can stop a cooled drag before its alpha target takes effect.
    .d3AlphaMin(0)
    .d3AlphaDecay(0.065)
    .d3VelocityDecay(0.52)
    .cooldownTime(1350)
  view.d3Force('center', null)
  // Keep native link strength and bounded charge spacing, plus gentle centroid gravity for disconnected components.
  view.d3Force('link')?.distance(145)
  view.d3Force('charge')?.strength(CHARGE_STRENGTH).distanceMax(CHARGE_DISTANCE_MAX)
  view.d3Force('gravity', createCentroidGravity<ForceNode>(GRAVITY_STRENGTH, 2))
}
