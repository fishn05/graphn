import { useEffect, useRef, useState } from 'react'
import type { ForceGraph3DInstance } from '3d-force-graph'
import { edgeWeightFont, nodeLabelFont } from './canvas-fonts'
import { CHARGE_DISTANCE_MAX, CHARGE_STRENGTH, GRAVITY_STRENGTH, createCentroidGravity } from './force-2d'
import { NODE_RADIUS, ZOOM_STEP, type GraphCanvasProps } from './GraphCanvas'
import { createForceData, sameTopology, type ForceLink, type ForceNode } from './force-data'
import type { GraphModel } from '../model/graph'
import { attachConnectionGesture } from '../editor/connection-gesture'
import { animateIncidentHighlight, createHoverTransition } from './graph-animation'
import { BACKGROUND, HOVER_COLOR, INCIDENT_EDGE_COLOR, LABEL_COLOR, SELECTED_EDGE_COLOR, mixHexColors } from '../graph-colors'
import { algorithmEdgeColor, algorithmNodeColor, baseEdgeColor, isAlgorithmEdgeLabeled } from './algorithm-highlights'

type View = ForceGraph3DInstance<ForceNode, ForceLink>
type Props = GraphCanvasProps & { onUnavailable: () => void }
type OrbitControls = { target: { x: number; y: number; z: number }; minDistance: number; maxDistance: number }
type MaterialColor = { getHexString(): string; set: (color: string) => void }
type TintMaterial = { color: MaterialColor; clone(): TintMaterial; dispose(): void }
type TintObject = { material?: TintMaterial }

function createHoverTint<T extends object>(baseColor: (item: T) => string | null) {
  const objects = new WeakMap<T, TintObject>()
  const tints = new WeakMap<TintObject, { original: TintMaterial; material: TintMaterial; ink: string }>()
  const paint = (item: T, amount: number) => {
    const object = objects.get(item)
    if (!object?.material?.color) return
    let tint = tints.get(object)
    // The graph can replace the material when selection or MST state changes.
    if (tint && object.material !== tint.material) {
      tints.delete(object)
      tint = undefined
    }
    const base = amount > 0 ? baseColor(item) : null
    if (!base) {
      if (tint) {
        object.material = tint.original
        tint.material.dispose()
        tints.delete(object)
      }
      return
    }
    if (!tint) {
      // Default materials are shared by color; tint only this object.
      tint = { original: object.material, material: object.material.clone(), ink: '' }
      object.material = tint.material
      tints.set(object, tint)
    }
    const ink = mixHexColors(base, HOVER_COLOR, amount)
    if (ink !== tint.ink) {
      tint.material.color.set(ink)
      tint.ink = ink
    }
  }
  const hover = createHoverTransition<T>(paint)
  return {
    set: hover.set,
    dispose: hover.dispose,
    track(item: T, object: TintObject) {
      objects.set(item, object)
      const amount = hover.get(item)
      if (amount > 0) paint(item, amount)
    },
  }
}

function createLabelRenderer(getView: () => View | undefined, getDisplay: () => Pick<GraphCanvasProps, 'showWeights' | 'algorithmHighlights' | 'labelFonts'>) {
  const domElement = document.createElement('canvas')
  domElement.setAttribute('aria-hidden', 'true')
  const ctx = domElement.getContext('2d')
  let width = 0
  let height = 0
  let pixelRatio = 1

  return {
    domElement,
    setSize(w: number, h: number) {
      width = w
      height = h
      pixelRatio = Math.min(2, window.devicePixelRatio)
      domElement.width = Math.round(w * pixelRatio)
      domElement.height = Math.round(h * pixelRatio)
      domElement.style.width = `${w}px`
      domElement.style.height = `${h}px`
    },
    render() {
      const view = getView()
      if (!view || !ctx) return
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 3
      ctx.strokeStyle = BACKGROUND

      const camera = view.camera()
      const m = camera.matrixWorldInverse.elements
      const focalLength = camera.projectionMatrix.elements[5] * height / 2
      const { showWeights, algorithmHighlights, labelFonts } = getDisplay()
      const draw = (text: string, x: number, y: number, z: number, radius = 0) => {
        // Screen projection alone would also draw points behind the camera.
        const depth = -(m[2] * x + m[6] * y + m[10] * z + m[14])
        if (!(depth >= camera.near && depth <= camera.far)) return
        const point = view.graph2ScreenCoords(x, y, z)
        const labelY = point.y + (radius ? radius * focalLength / depth + 9 * labelFonts.nodeLabelScale : 0)
        ctx.strokeText(text, point.x, labelY)
        ctx.fillText(text, point.x, labelY)
      }

      const { nodes, links } = view.graphData()
      ctx.font = edgeWeightFont(labelFonts)
      for (const { id, source, target, weight } of links) {
        if (!showWeights && !isAlgorithmEdgeLabeled(algorithmHighlights, id)) continue
        if (typeof source !== 'object' || typeof target !== 'object') continue
        ctx.fillStyle = algorithmEdgeColor(algorithmHighlights, id) ?? LABEL_COLOR
        draw(String(weight), (source.x + target.x) / 2, (source.y + target.y) / 2,
          ((source.z ?? 0) + (target.z ?? 0)) / 2)
      }

      ctx.fillStyle = LABEL_COLOR
      ctx.font = nodeLabelFont(labelFonts)
      for (const { label, x, y, z } of nodes) draw(label, x, y, z ?? 0, NODE_RADIUS)
    },
  }
}

function fitView(view: View) {
  if (view.width() && view.height() && view.graphData().nodes.length) {
    view.zoomToFit(0, Math.min(65, view.width() / 6, view.height() / 6))
  }
}

function endpointId(endpoint: ForceLink['source']) {
  return typeof endpoint === 'object' ? endpoint?.id : endpoint
}

export function GraphCanvas3D(props: Props) {
  const { graph, placement, selection, algorithmHighlights, paused, resetSignal, fitSignal, zoomStep } = props
  const hostRef = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const loaded = useRef<{ graph: GraphModel; resetSignal: number } | null>(null)
  const pendingFit = useRef(false)
  const appliedZoomStep = useRef(zoomStep)
  const captureHighlightColor = useRef<((link: ForceLink, color: MaterialColor) => void) | null>(null)
  const [view, setView] = useState<View | null>(null)
  latest.current = props

  useEffect(() => {
    const host = hostRef.current!
    let active = true
    let instance: View | undefined
    let observer: ResizeObserver | undefined
    let canvas: HTMLCanvasElement | undefined
    let connection: ReturnType<typeof attachConnectionGesture> | undefined
    let fitFrame = 0
    const nodeHover = createHoverTint<ForceNode>((node) => {
      const { selection, algorithmHighlights } = latest.current
      if (algorithmNodeColor(algorithmHighlights, node.id) || (selection?.kind === 'node' && selection.id === node.id)) return null
      return node.accent
    })
    const edgeHover = createHoverTint<ForceLink>((link) => {
      const { selection, algorithmHighlights } = latest.current
      if (algorithmEdgeColor(algorithmHighlights, link.id) || (selection?.kind === 'edge' && selection.id === link.id) ||
        (selection?.kind === 'node' && (selection.id === endpointId(link.source) || selection.id === endpointId(link.target)))) return null
      return baseEdgeColor(algorithmHighlights)
    })
    const unavailable = () => { if (active) latest.current.onUnavailable() }

    void import('3d-force-graph').then(({ default: ForceGraph3D }) => {
      if (!active) return
      const surface = document.createElement('canvas')
      const context = surface.getContext('webgl2', { antialias: true })
      if (!context) return unavailable()
      // Extra renderers run every frame, even with physics paused, outside the picking scene.
      const labels = createLabelRenderer(() => instance, () => latest.current)
      const next = new ForceGraph3D(host, {
        controlType: 'orbit',
        rendererConfig: { canvas: surface, context },
        extraRenderers: [labels],
      }) as unknown as View
      instance = next
      const project = (node: ForceNode) => {
        const z = node.z ?? 0
        const camera = next.camera()
        const m = camera.matrixWorldInverse.elements
        const depth = -(m[2] * node.x + m[6] * node.y + m[10] * z + m[14])
        if (depth < camera.near || depth > camera.far) return
        const radius = NODE_RADIUS * camera.projectionMatrix.elements[5] * host.clientHeight / (2 * depth)
        return { ...next.graph2ScreenCoords(node.x, node.y, z), radius, depth, id: node.id }
      }
      connection = attachConnectionGesture(host, {
        enabled: () => latest.current.canConnect,
        locate: (id) => {
          const node = next.graphData().nodes.find((node) => node.id === id)
          return node && project(node)
        },
        nodeAt: (point, pointerType) => next.graphData().nodes.flatMap((node) => project(node) ?? [])
          .filter((node) => Math.hypot(node.x - point.x, node.y - point.y) <= Math.max(node.radius, pointerType === 'touch' ? 18 : 0))
          .sort((a, b) => a.depth - b.depth)[0],
        onConnect: (from, to) => latest.current.onConnect(from, to),
      })
      const fitPending = () => {
        if (!pendingFit.current) return
        pendingFit.current = false
        // zoomToFit uses scene matrices, which are updated after the engine callback.
        fitFrame = requestAnimationFrame(() => fitView(next))
      }
      next
        .backgroundColor(BACKGROUND)
        .showNavInfo(false)
        .nodeRelSize(NODE_RADIUS)
        .nodeResolution(16)
        .nodeOpacity(1)
        .nodeLabel(() => '')
        .linkOpacity(0.8)
        .linkHoverPrecision(4)
        .linkLabel(() => '')
        .nodePositionUpdate((object, _position, node) => nodeHover.track(node, object as TintObject))
        .linkPositionUpdate((object, _position, link) => {
          const edge = object as TintObject
          edgeHover.track(link, edge)
          if (edge.material?.color) captureHighlightColor.current?.(link, edge.material.color)
        })
        .onNodeHover(nodeHover.set)
        .onLinkHover(edgeHover.set)
        .d3AlphaDecay(0.065)
        .d3VelocityDecay(0.52)
        .cooldownTime(1350)
        .onNodeClick((node) => {
          const hit = { kind: 'node', id: node.id } as const
          if (!connection?.handlePick(hit)) latest.current.onPick(hit, node)
        })
        .onLinkClick((link) => {
          const hit = { kind: 'edge', id: link.id } as const
          if (!connection?.handlePick(hit)) latest.current.onPick(hit, { x: 0, y: 0 })
        })
        .onBackgroundClick((event) => {
          if (connection?.handlePick(null)) return
          const bounds = host.getBoundingClientRect()
          const camera = next.cameraPosition()
          const { target } = next.controls() as OrbitControls
          const depth = Math.hypot(camera.x - target.x, camera.y - target.y, camera.z - target.z)
          const point = next.screen2GraphCoords(event.clientX - bounds.left, event.clientY - bounds.top, depth)
          latest.current.onPick(null, point)
        })
        .onNodeDrag((node) => { connection?.onDrag(); latest.current.onDragNode(node.id) })
        .onEngineTick(fitPending)
        .onEngineStop(fitPending)
      next.d3Force('link')?.distance(120)
      next.d3Force('charge')?.strength(CHARGE_STRENGTH).distanceMax(CHARGE_DISTANCE_MAX)
      next.d3Force('gravity', createCentroidGravity<ForceNode>(GRAVITY_STRENGTH, 3))

      canvas = surface
      surface.classList.add('graph-canvas')
      surface.tabIndex = 0
      surface.setAttribute('role', 'img')
      surface.setAttribute('aria-label', 'Interactive 3D weighted graph canvas')
      surface.setAttribute('aria-describedby', 'canvas-help')
      surface.addEventListener('webglcontextlost', unavailable)
      const resize = () => {
        next.width(host.clientWidth).height(host.clientHeight)
        cancelAnimationFrame(fitFrame)
        fitFrame = requestAnimationFrame(() => fitView(next))
      }
      observer = new ResizeObserver(resize)
      observer.observe(host)
      resize()
      setView(() => next)
    }).catch(unavailable)

    return () => {
      active = false
      connection?.dispose()
      nodeHover.dispose()
      edgeHover.dispose()
      cancelAnimationFrame(fitFrame)
      observer?.disconnect()
      canvas?.removeEventListener('webglcontextlost', unavailable)
      if (instance) {
        const renderer = instance.renderer()
        instance._destructor()
        renderer.forceContextLoss()
      }
      host.replaceChildren()
      loaded.current = null
    }
  }, [])

  useEffect(() => {
    if (!view) return
    const previous = loaded.current
    loaded.current = { graph, resetSignal }
    if (!previous || previous.resetSignal !== resetSignal) {
      pendingFit.current = true
      view.warmupTicks(120).graphData(createForceData(graph, undefined, null, 3))
    } else if (!sameTopology(previous.graph, graph)) {
      view.warmupTicks(0).graphData(createForceData(graph, view.graphData(), placement, 3))
    } else {
      const labels = new Map(graph.nodes.map(({ id, label }) => [id, label]))
      for (const node of view.graphData().nodes) node.label = labels.get(node.id)!
      const weights = new Map(graph.edges.map(({ id, weight }) => [id, weight]))
      for (const link of view.graphData().links) link.weight = weights.get(link.id)!
    }
  }, [view, graph, placement, resetSignal])

  useEffect(() => {
    if (!view) return
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const syncPause = () => {
      const frozen = paused || reducedMotion.matches
      const wasFrozen = view.cooldownTicks() === 0
      view.cooldownTicks(frozen ? 0 : Infinity)
      if (!frozen && wasFrozen) view.d3ReheatSimulation()
    }
    syncPause()
    reducedMotion.addEventListener('change', syncPause)
    return () => reducedMotion.removeEventListener('change', syncPause)
  }, [view, paused])

  const selectedId = selection?.id
  const selectedKind = selection?.kind
  useEffect(() => {
    if (!view) return
    const baseColor = baseEdgeColor(algorithmHighlights)
    const isIncident = (link: ForceLink) => selectedKind === 'node' && !algorithmEdgeColor(algorithmHighlights, link.id) &&
      (selectedId === endpointId(link.source) || selectedId === endpointId(link.target))
    view.nodeColor((node) => algorithmNodeColor(algorithmHighlights, node.id) ??
      (selectedKind === 'node' && selectedId === node.id ? SELECTED_EDGE_COLOR : node.accent))
    view.linkWidth((link) => algorithmEdgeColor(algorithmHighlights, link.id) ? 1.6 : 0)
    view.linkColor((link) => algorithmEdgeColor(algorithmHighlights, link.id) ?? (isIncident(link) ? INCIDENT_EDGE_COLOR :
      selectedKind === 'edge' && selectedId === link.id ? SELECTED_EDGE_COLOR : baseColor))
    if (!view.graphData().links.some(isIncident)) return

    // Updating linkColor each frame rebuilds the library's drag controls. Tint only
    // the gold materials it creates for incident edges during its position update.
    const colors = new Set<MaterialColor>()
    const goldHex = INCIDENT_EDGE_COLOR.slice(1)
    let ink = baseColor
    const stop = animateIncidentHighlight((progress) => {
      ink = mixHexColors(baseColor, INCIDENT_EDGE_COLOR, progress)
      for (const color of colors) color.set(ink)
      captureHighlightColor.current = progress === 1 ? null : (link, color) => {
        if (!colors.has(color) && isIncident(link) && color.getHexString() === goldHex) {
          colors.add(color)
          color.set(ink)
        }
      }
    })
    return () => {
      stop?.()
      captureHighlightColor.current = null
      for (const color of colors) color.set(INCIDENT_EDGE_COLOR)
    }
  }, [view, selectedId, selectedKind, algorithmHighlights])

  useEffect(() => { if (view && !pendingFit.current) fitView(view) }, [view, fitSignal])

  useEffect(() => {
    if (!view) return
    const steps = zoomStep - appliedZoomStep.current
    appliedZoomStep.current = zoomStep
    if (!steps) return
    const camera = view.cameraPosition()
    const { target, minDistance, maxDistance } = view.controls() as OrbitControls
    const offset = { x: camera.x - target.x, y: camera.y - target.y, z: camera.z - target.z }
    const distance = Math.hypot(offset.x, offset.y, offset.z)
    if (!distance) return
    const near = Math.min(distance, Math.max(minDistance, NODE_RADIUS * 2))
    const far = Math.max(distance, Math.min(maxDistance, view.camera().far / 2))
    const scale = Math.min(far, Math.max(near, distance / ZOOM_STEP ** steps)) / distance
    view.cameraPosition({ x: target.x + offset.x * scale, y: target.y + offset.y * scale, z: target.z + offset.z * scale }, target)
  }, [view, zoomStep])

  return (
    <>
      <div ref={hostRef} className={`graph-stage${props.editing ? ' is-editing' : ''}`} />
      {!view && <p className="canvas-status" role="status">Loading 3D view…</p>}
    </>
  )
}
