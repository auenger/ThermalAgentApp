import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { DisplayAppearance, DisplayCamera, DisplayScene } from './types'
import { combinedBounds, explodedOffset, fitDistance, type ExplodeAxis } from './display-geometry'

export interface CadViewportProps {
  scene: DisplayScene
  selectedId: string | null
  selectedIds?: string[]
  hidden: Set<string>
  onSelect(id: string, additive?: boolean): void
  appearance?: Record<string, DisplayAppearance>
  explode?: number
  explodeAxis?: ExplodeAxis
  opacity?: number
  clipAxis?: 'off' | 'x' | 'y' | 'z'
  clipPosition?: number
  focusId?: string | null
  focusToken?: number
  initialCamera?: DisplayCamera
  onCameraChange?(camera: DisplayCamera): void
}

export function CadViewport(props: CadViewportProps) {
  const { scene } = props
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(props); latest.current = props
  const update = useRef<(() => void) | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const element = host.current!
    let renderer: THREE.WebGLRenderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }) }
    catch { setError('3D 显示不可用，请使用实体列表配置。'); return }
    setError('')
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setClearColor(0xf1f4f7)
    renderer.localClippingEnabled = true
    element.appendChild(renderer.domElement)
    renderer.domElement.setAttribute('aria-label', 'STEP 三维模型')
    renderer.domElement.tabIndex = 0
    const labels = document.createElement('div')
    labels.setAttribute('aria-hidden', 'true')
    Object.assign(labels.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden' })
    element.appendChild(labels)
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100000)
    camera.up.set(0, 0, 1)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    world.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2.5))
    const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(1, -2, 3); world.add(light)
    const sceneBounds = combinedBounds(scene.meshes.map(mesh => mesh.bounds))
    const box = new THREE.Box3(new THREE.Vector3(...sceneBounds.slice(0, 3)), new THREE.Vector3(...sceneBounds.slice(3, 6)))
    const center = box.getCenter(new THREE.Vector3()), diagonal = Math.max(box.getSize(new THREE.Vector3()).length(), 0.1)
    const objects = scene.meshes.map((mesh, index) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3))
      geometry.setIndex(mesh.indices)
      if (mesh.normals) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3))
      else geometry.computeVertexNormals()
      const color = mesh.color ? new THREE.Color().setRGB(mesh.color[0], mesh.color[1], mesh.color[2]) : new THREE.Color(index % 2 ? 0x8b9da8 : 0xb8a275)
      const material = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, side: THREE.DoubleSide })
      const object = new THREE.Mesh(geometry, material); object.userData.id = mesh.id; world.add(object)
      const label = document.createElement('span')
      Object.assign(label.style, { display: 'none', position: 'absolute', padding: '3px 7px', borderRadius: '5px', fontSize: '11px', lineHeight: '17px', whiteSpace: 'nowrap', background: 'var(--colorNeutralBackground1, #fff)', color: 'var(--colorNeutralForeground1, #243746)', border: '1px solid #9aafbd', boxShadow: '0 1px 4px #0002', transform: 'translate(-50%, -100%)' })
      labels.appendChild(label)
      return { object, mesh, baseColor: color.clone(), label, anchor: new THREE.Vector3(...[0, 1, 2].map(i => (mesh.bounds[i] + mesh.bounds[i + 3]) / 2)) }
    })
    controls.target.copy(center); camera.position.copy(center).add(new THREE.Vector3(1, -1.4, 1).normalize().multiplyScalar(diagonal * 1.8))
    camera.near = diagonal / 10000; camera.far = diagonal * 100; camera.updateProjectionMatrix()
    let plane: THREE.Plane | null = null, frame = 0, live = true
    let cameraTimer: ReturnType<typeof setTimeout> | undefined
    let restoredCamera = false, cameraTouched = false, lastFocusKey = ''
    function notifyCamera() {
      clearTimeout(cameraTimer)
      cameraTimer = setTimeout(() => {
        if (live) latest.current.onCameraChange?.({ position: camera.position.toArray(), target: controls.target.toArray() })
      }, 200)
    }
    function requestRender() { if (live && !frame) frame = requestAnimationFrame(draw) }
    function focusPart(id?: string | null) {
      // Drain old damping before assigning an explicit camera pose, so reset stays put.
      const damping = controls.enableDamping
      controls.enableDamping = false; controls.update()
      const entry = id ? objects.find(item => item.mesh.id === id) : undefined
      const framed = entry ? [entry] : objects.filter(item => item.object.visible)
      const bounds = framed.length ? combinedBounds(framed.map(({ mesh, object }) => mesh.bounds.map((value, index) => value + object.position.getComponent(index % 3)))) : sceneBounds
      const target = new THREE.Vector3(...[0, 1, 2].map(i => (bounds[i] + bounds[i + 3]) / 2))
      const direction = entry ? camera.position.clone().sub(controls.target).normalize() : new THREE.Vector3(1, -1.4, 1).normalize()
      if (!direction.lengthSq()) direction.set(1, -1.4, 1).normalize()
      controls.target.copy(target)
      camera.position.copy(target).addScaledVector(direction, fitDistance(bounds, camera.fov, camera.aspect))
      controls.update(); controls.enableDamping = damping
      cameraTouched = true; requestRender(); notifyCamera()
    }
    function draw() {
      frame = 0
      if (!live) return
      const changed = controls.update()
      renderer.render(world, camera)
      for (const { object, label, anchor } of objects) {
        if (!object.visible || !label.textContent) { label.style.display = 'none'; continue }
        const position = anchor.clone().add(object.position)
        if (plane && plane.distanceToPoint(position) < 0) { label.style.display = 'none'; continue }
        position.project(camera)
        label.style.display = position.z >= -1 && position.z <= 1 && Math.abs(position.x) <= 1 && Math.abs(position.y) <= 1 ? 'block' : 'none'
        label.style.left = `${(position.x + 1) * element.clientWidth / 2}px`
        label.style.top = `${(1 - position.y) * element.clientHeight / 2}px`
      }
      if (changed) requestRender()
    }
    function refresh() {
      const settings = latest.current
      const selected = new Set(settings.selectedIds ?? (settings.selectedId ? [settings.selectedId] : []))
      const clipAxis = settings.clipAxis ?? 'off'
      if (clipAxis === 'off') plane = null
      else {
        const axis = { x: 0, y: 1, z: 2 }[clipAxis], normal = new THREE.Vector3().setComponent(axis, -1)
        const cut = sceneBounds[axis] + (sceneBounds[axis + 3] - sceneBounds[axis]) * Math.min(Math.max(settings.clipPosition ?? 1, 0), 1)
        plane = new THREE.Plane(normal, cut)
      }
      for (const [index, { object, mesh, baseColor, label }] of objects.entries()) {
        object.visible = !settings.hidden.has(mesh.id)
        object.position.set(...explodedOffset(mesh.bounds, sceneBounds, index, objects.length, settings.explode ?? 0, settings.explodeAxis ?? 'radial'))
        const appearance = settings.appearance?.[mesh.id]
        object.material.color.copy(appearance?.color ? new THREE.Color(appearance.color) : baseColor)
        object.material.emissive.setHex(selected.has(mesh.id) ? 0x005f9b : 0)
        const opacity = Math.min(Math.max(settings.opacity ?? 1, 0.15), 1)
        const transparent = opacity < 1
        if (object.material.transparent !== transparent || !!object.material.clippingPlanes?.length !== !!plane) object.material.needsUpdate = true
        object.material.transparent = transparent; object.material.opacity = opacity; object.material.depthWrite = !transparent
        object.material.clippingPlanes = plane ? [plane] : []
        label.textContent = appearance?.label || appearance?.monitor || selected.has(mesh.id)
          ? `${appearance?.label || mesh.name}${appearance?.monitor ? ' · 中心监测（示意）' : ''}` : ''
      }
      const initial = settings.initialCamera
      // A delayed save receipt is not a new camera command. Restore at most once,
      // and never overwrite an orbit, zoom or explicit focus already made here.
      if (!restoredCamera && !cameraTouched && initial && initial.position.length === 3 && initial.target.length === 3 && [...initial.position, ...initial.target].every(Number.isFinite) && initial.position.some((value, index) => value !== initial.target[index])) {
        camera.position.fromArray(initial.position); controls.target.fromArray(initial.target)
        restoredCamera = true
      }
      const focusKey = `${settings.focusId ?? ''}:${settings.focusToken ?? 0}`
      if (focusKey !== lastFocusKey && (settings.focusId || settings.focusToken)) {
        focusPart(settings.focusId)
      }
      lastFocusKey = focusKey
      requestRender()
    }
    const resize = () => {
      const width = Math.max(element.clientWidth, 1), height = Math.max(element.clientHeight, 1)
      renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix(); requestRender()
    }
    const observer = new ResizeObserver(resize); observer.observe(element); resize()
    camera.position.copy(center).addScaledVector(new THREE.Vector3(1, -1.4, 1).normalize(), fitDistance(sceneBounds, camera.fov, camera.aspect))
    controls.addEventListener('change', requestRender)
    controls.addEventListener('end', notifyCamera)
    const touchCamera = () => { cameraTouched = true }
    controls.addEventListener('start', touchCamera)
    let start = { x: 0, y: 0, button: 0 }
    const down = (e: PointerEvent) => { start = { x: e.clientX, y: e.clientY, button: e.button } }
    const pick = (e: PointerEvent) => {
      if (start.button !== 0 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5) return
      const bounds = renderer.domElement.getBoundingClientRect()
      world.updateMatrixWorld(true); camera.updateMatrixWorld(true)
      const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2((e.clientX - bounds.left) / bounds.width * 2 - 1, -(e.clientY - bounds.top) / bounds.height * 2 + 1), camera)
      const hit = ray.intersectObjects(objects.filter(item => item.object.visible).map(item => item.object)).find(item => !plane || plane.distanceToPoint(item.point) >= 0)
      if (hit) latest.current.onSelect(hit.object.userData.id, e.ctrlKey || e.metaKey || e.shiftKey)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || e.ctrlKey || e.metaKey || e.altKey) return
      e.preventDefault()
      focusPart(latest.current.selectedId)
    }
    renderer.domElement.addEventListener('pointerdown', down); renderer.domElement.addEventListener('pointerup', pick); renderer.domElement.addEventListener('keydown', key)
    update.current = refresh; refresh()
    return () => {
      live = false; update.current = null
      clearTimeout(cameraTimer); cancelAnimationFrame(frame); observer.disconnect()
      controls.removeEventListener('change', requestRender); controls.removeEventListener('end', notifyCamera); controls.removeEventListener('start', touchCamera); controls.dispose()
      renderer.domElement.removeEventListener('pointerdown', down); renderer.domElement.removeEventListener('pointerup', pick); renderer.domElement.removeEventListener('keydown', key)
      for (const { object } of objects) { object.geometry.dispose(); object.material.dispose() }
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove(); labels.remove()
    }
  }, [scene])
  useEffect(() => { update.current?.() })
  return <div className="cad-viewport" ref={host} style={{ position: 'relative' }}>{error && <p role="alert">{error}</p>}</div>
}
