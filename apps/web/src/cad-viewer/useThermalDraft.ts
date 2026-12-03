import { useCallback, useRef, useState } from 'react'
import type { ThermalModelSpec } from '@thermal-agent/contracts'

// The Core parser emits a different property order from initial-spec. Compare values,
// so an unchanged draft stays saved after returning to the task or reopening the App.
const signature = (value: unknown) => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)

/** One draft shared by the properties panel, batch actions and table. */
export function useThermalDraft() {
  const [spec, setSpec] = useState<ThermalModelSpec | null>(null)
  const [saved, setSaved] = useState('')
  const [history, setHistory] = useState<{ past: ThermalModelSpec[]; future: ThermalModelSpec[] }>({ past: [], future: [] })
  const current = useRef(spec); current.current = spec
  const load = useCallback((value: ThermalModelSpec | null, savedValue: ThermalModelSpec | null = value) => {
    current.current = value; setSpec(value); setSaved(signature(savedValue)); setHistory({ past: [], future: [] })
  }, [])
  const edit = useCallback((patch: Partial<ThermalModelSpec>) => {
    const previous = current.current
    if (!previous) return
    const next = { ...previous, ...patch }
    if (signature(previous) === signature(next)) return
    setHistory(h => ({ past: [...h.past.slice(-39), previous], future: [] }))
    current.current = next; setSpec(next)
  }, [])
  const undo = () => {
    if (!history.past.length || !current.current) return
    const next = history.past.at(-1)!
    setHistory({ past: history.past.slice(0, -1), future: [current.current, ...history.future] }); current.current = next; setSpec(next)
  }
  const redo = () => {
    if (!history.future.length || !current.current) return
    const next = history.future[0]
    setHistory({ past: [...history.past, current.current], future: history.future.slice(1) }); current.current = next; setSpec(next)
  }
  return { spec, load, edit, undo, redo, canUndo: !!history.past.length, canRedo: !!history.future.length,
    dirty: !!spec && signature(spec) !== saved, markSaved: (value: ThermalModelSpec) => setSaved(signature(value)) }
}
