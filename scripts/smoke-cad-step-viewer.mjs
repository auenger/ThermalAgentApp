// Compatibility entry point: CAD viewing and model preparation now share one workbench.
// This invokes the same single normal workflow; run either smoke command, not both.
// Run after pnpm build; EGO_TASK_SPACE / EGO_PAGE select an existing ego-browser page.
import './smoke-model-preparation.mjs'
