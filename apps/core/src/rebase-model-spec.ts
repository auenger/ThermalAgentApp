import { createThermalModelSpec, validateThermalModelSpec, type CadInspection, type CadObject, type ThermalModelSpec } from '@thermal-agent/contracts'

/** Restore physical inputs from an immutable failed preparation after reimporting the same CAD.
 * Changed, missing or ambiguous geometry never inherits a material/power confirmation by name alone. */
export function rebaseModelSpec(source: ThermalModelSpec, previous: CadInspection, target: CadInspection) {
  if (!previous.catalog || !target.catalog || target.status !== 'SUCCEEDED' || !target.catalogSha256 ||
    source.sourceSha256 !== previous.sourceSha256 || source.sourceSha256 !== target.sourceSha256 || source.catalogSha256 !== previous.catalogSha256) throw new Error('Configuration migration requires successful imports of the same source CAD')
  const geometry = (item: CadObject) => JSON.stringify({ type: item.type, boundingBox: item.boundingBox, volume: item.volume })
  const oldObjects = previous.catalog.objects, newObjects = target.catalog.objects
  const unitsMatch = source.units === target.catalog.units && previous.catalog.units === target.catalog.units
  const mapping: Array<{ previousKey: string; objectKey: string; name: string; evidence: string }> = []
  const unresolved: Array<{ objectKey: string; name: string; reason: string }> = []
  const used = new Set<string>()
  const base = createThermalModelSpec(target)
  const objects = newObjects.map((item, index) => {
    let match: CadObject | undefined
    let evidence = 'unique-name-and-identical-geometry'
    const named = oldObjects.filter(old => old.name === item.name)
    if (unitsMatch && named.length === 1 && newObjects.filter(next => next.name === item.name).length === 1 && geometry(named[0]) === geometry(item)) match = named[0]
    if (!match && unitsMatch) {
      const sameGeometry = oldObjects.filter(old => geometry(old) === geometry(item))
      if (sameGeometry.length === 1 && newObjects.filter(next => geometry(next) === geometry(item)).length === 1) {
        match = sameGeometry[0]; evidence = 'unique-identical-geometry'
      }
    }
    const configured = match && !used.has(match.key) ? source.objects.find(old => old.objectKey === match.key) : undefined
    if (!match || !configured) {
      unresolved.push({ objectKey: item.key, name: item.name, reason: unitsMatch ? '实体几何已变化、对应不唯一或旧配置缺失；需由 Agent 检查后配置。' : '单位已变化，需重新核对尺寸、材料与功率对应。' })
      return base.objects[index]
    }
    used.add(match.key)
    mapping.push({ previousKey: match.key, objectKey: item.key, name: item.name, evidence })
    return { ...structuredClone(configured), objectKey: item.key }
  })
  for (const item of source.objects) if (!used.has(item.objectKey)) unresolved.push({ objectKey: item.objectKey,
    name: oldObjects.find(old => old.key === item.objectKey)?.name ?? item.objectKey, reason: '旧实体没有唯一的新对应，不能静默丢弃其配置。' })
  const unchanged = !unresolved.length && unitsMatch && JSON.stringify(previous.catalog.boundingBox) === JSON.stringify(target.catalog.boundingBox)
  const spec: ThermalModelSpec = { ...structuredClone(source), sourceSha256: target.sourceSha256, inspectionId: target.id, catalogSha256: target.catalogSha256,
    aedtVersion: target.version, units: target.catalog.units, objects,
    dimensionsConfirmed: unchanged && source.dimensionsConfirmed,
    assumptionsConfirmed: unchanged && source.assumptionsConfirmed }
  const issues = validateThermalModelSpec(spec, target)
  return { spec, mapping, unresolved, canGenerate: !issues.length, issues,
    instruction: issues.length ? '由 DSH 检查未对应实体与配置缺口；仅缺少无法推断的工程输入时询问用户。不得伪造确认。'
      : '已有工程输入已按同一 CAD 的真实对象迁移，可保存配置并重新生成、验证。此结果不代表工程验证通过。' }
}
