import { DatabaseSync } from 'node:sqlite'
import type { CadVisualState, CadVisualStateInput } from '@thermal-agent/contracts'

export class CadVisualVersionConflict extends Error {}

/** Each save is an immutable revision; the latest revision is the current UI state. */
export class CadVisualStateStore {
  private readonly db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS cad_visual_states (
        task_id TEXT NOT NULL REFERENCES tasks(id),
        inspection_id TEXT NOT NULL REFERENCES cad_inspections(id),
        version INTEGER NOT NULL,
        record_json TEXT NOT NULL,
        PRIMARY KEY(task_id, inspection_id, version)
      );
      INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (17, datetime('now'));
    `)
  }
  close(): void { this.db.close() }
  current(taskId: string, inspectionId: string): CadVisualState | null {
    const row = this.db.prepare('SELECT record_json FROM cad_visual_states WHERE task_id = ? AND inspection_id = ? ORDER BY version DESC LIMIT 1').get(taskId, inspectionId)
    return row ? JSON.parse(String(row.record_json)) as CadVisualState : null
  }
  revision(taskId: string, inspectionId: string, version: number): CadVisualState | null {
    const row = this.db.prepare('SELECT record_json FROM cad_visual_states WHERE task_id = ? AND inspection_id = ? AND version = ?').get(taskId, inspectionId, version)
    return row ? JSON.parse(String(row.record_json)) as CadVisualState : null
  }
  save(input: CadVisualStateInput, expectedVersion: number): CadVisualState {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.current(input.taskId, input.inspectionId)
      if ((current?.version ?? 0) !== expectedVersion) throw new CadVisualVersionConflict('部件对应或显示配置已在其他窗口更新，请重新载入后再保存')
      const state: CadVisualState = { ...input, version: expectedVersion + 1, updatedAt: new Date().toISOString() }
      this.db.prepare('INSERT INTO cad_visual_states(task_id, inspection_id, version, record_json) VALUES (?, ?, ?, ?)').run(input.taskId, input.inspectionId, state.version, JSON.stringify(state))
      this.db.exec('COMMIT')
      return state
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
}
