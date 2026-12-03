// Browser-only observation, injected before the app loads. No production source changes.
// Retains references for counting, so these measurements are NOT a heap/VRAM leak benchmark.
(() => {
  const workers = [], contexts = [], observers = [], listeners = [], pendingFrames = new Set()
  const frameCounts = { requested: 0, fired: 0, cancelled: 0 }
  const NativeWorker = window.Worker
  window.Worker = class extends NativeWorker {
    constructor(...args) { super(...args); this.__life = { url: String(args[0]), terminated: false }; workers.push(this.__life) }
    terminate() { this.__life.terminated = true; return super.terminate() }
  }
  const nativeRequest = window.requestAnimationFrame, nativeCancel = window.cancelAnimationFrame
  window.requestAnimationFrame = function(callback) {
    let id
    id = nativeRequest.call(window, time => { pendingFrames.delete(id); frameCounts.fired++; callback(time) })
    pendingFrames.add(id); frameCounts.requested++; return id
  }
  window.cancelAnimationFrame = function(id) { if (pendingFrames.delete(id)) frameCounts.cancelled++; return nativeCancel.call(window, id) }
  const NativeObserver = window.ResizeObserver
  window.ResizeObserver = class extends NativeObserver {
    constructor(callback) { super(callback); this.__life = { targets: new Set() }; observers.push(this.__life) }
    observe(target, ...args) { this.__life.targets.add(target); return super.observe(target, ...args) }
    unobserve(target) { this.__life.targets.delete(target); return super.unobserve(target) }
    disconnect() { this.__life.targets.clear(); return super.disconnect() }
  }
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener
  const capture = options => typeof options === 'boolean' ? options : !!options?.capture
  EventTarget.prototype.addEventListener = function(type, callback, options) {
    if (this instanceof HTMLCanvasElement && !listeners.some(x => x.target === this && x.type === type && x.callback === callback && x.capture === capture(options)))
      listeners.push({ target: this, type, callback, capture: capture(options) })
    return add.call(this, type, callback, options)
  }
  EventTarget.prototype.removeEventListener = function(type, callback, options) {
    const index = listeners.findIndex(x => x.target === this && x.type === type && x.callback === callback && x.capture === capture(options))
    if (index >= 0) listeners.splice(index, 1)
    return remove.call(this, type, callback, options)
  }
  const getContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function(type, ...args) {
    const gl = getContext.call(this, type, ...args)
    if (gl && /^webgl/.test(type) && !contexts.some(x => x.gl === gl)) {
      const state = { gl, canvas: this, resources: {} }; contexts.push(state)
      for (const kind of ['Buffer', 'Texture', 'Program', 'Shader', 'Framebuffer', 'Renderbuffer', 'VertexArray']) {
        const create = gl['create' + kind], drop = gl['delete' + kind]
        if (!create || !drop) continue
        const active = new Set(), count = { created: 0, deleted: 0 }
        state.resources[kind] = { active, count }
        gl['create' + kind] = function(...values) { const value = create.apply(this, values); if (value) { active.add(value); count.created++ } return value }
        gl['delete' + kind] = function(value) { if (active.delete(value)) count.deleted++; return drop.call(this, value) }
      }
    }
    return gl
  }
  window.__cadLifecycle = () => ({
    capturedAt: new Date().toISOString(),
    canvasInDocument: document.querySelectorAll('.cad-viewport canvas').length,
    cadViewportsInDocument: document.querySelectorAll('.cad-viewport').length,
    workers: workers.map(x => ({ ...x })), activeWorkers: workers.filter(x => !x.terminated).length,
    pendingAnimationFrames: pendingFrames.size, frameCounts: { ...frameCounts },
    observedCadElements: observers.reduce((sum, x) => sum + [...x.targets].filter(el => el.classList?.contains('cad-viewport')).length, 0),
    activeCanvasListeners: listeners.length,
    contexts: contexts.map((x, index) => ({ index, canvasConnected: x.canvas.isConnected, contextLost: x.gl.isContextLost(),
      resources: Object.fromEntries(Object.entries(x.resources).map(([key, value]) => [key, { ...value.count, active: value.active.size }])) })),
  })
})()
