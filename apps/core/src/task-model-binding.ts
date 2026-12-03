/** A new source model cannot inherit acceptance or execution identities from the old one. */
export function resetTaskModelBinding(snapshot: Record<string, unknown>): Record<string, unknown> {
  const next = { ...snapshot }
  for (const key of ['sourceModel', 'simulationInput', 'inspection', 'capabilityAssessment', 'projectPath', 'cadSourcePath',
    'modelSha256', 'modelOriginalName', 'modelKind', 'autoFanRatio', 'fanSkillId', 'parameterPlanId', 'parentBaselineAttemptId']) delete next[key]
  return { ...next, intakeVersion: 2, selectedOptimizationSkillIds: Array.isArray(next.selectedOptimizationSkillIds) ? next.selectedOptimizationSkillIds : [], planConfirmed: false }
}
