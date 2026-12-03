import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { APP_OPERATIONS } from '../apps/core/dist/app-operation-catalog.js'

// Internal peer wire protocols and the live SSE stream are transports, not App commands.
const transportOnly = new Set(['/api/events', '/api/peer/v1/challenge', '/api/peer/v1/session', '/api/peer/v1/message'])
const uuid = '11111111-1111-4111-8111-111111111111'
const samplePath = value => value.replace(/\{([A-Za-z0-9]+)\}/g, (_, key) => key === 'sha256' || key === 'scriptId' ? 'a'.repeat(64) : key === 'sessionId' ? `session-${uuid}` : key === 'nodeId' ? `node-${'a'.repeat(32)}` : uuid)

test('every public Core command route and named action is discoverable by the embedded DSH', async () => {
  let checked = 0
  for (const file of ['server.ts', 'dynamic-script-service.ts']) {
    const source = await readFile(new URL(`../apps/core/src/${file}`, import.meta.url), 'utf8')
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const pathName = file === 'server.ts' ? 'url.pathname' : 'path'
    const commandPaths = APP_OPERATIONS.map(op => file === 'server.ts' ? samplePath(op.path) : samplePath(op.path).replace(/^\/api/, ''))
    function visit(node) {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && node.left.getText(ast) === pathName && ts.isStringLiteral(node.right)) {
        const route = node.right.text
        const full = file === 'server.ts' ? route : `/api${route}`
        if (!transportOnly.has(full)) {
          assert.ok(APP_OPERATIONS.some(op => op.path === full), `Missing Agent operation for ${full}`)
          checked++
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'match' && node.expression.expression.getText(ast) === pathName && node.arguments[0]?.kind === ts.SyntaxKind.RegularExpressionLiteral) {
        const literal = node.arguments[0].getText(ast), end = literal.lastIndexOf('/')
        const pattern = literal.slice(1, end), matcher = new RegExp(pattern, literal.slice(end + 1))
        assert.ok(commandPaths.some(path => matcher.test(path)), `Missing Agent route for ${file}: ${pattern}`)
        for (const group of pattern.matchAll(/\(([a-z][a-z-]*(?:\|[a-z][a-z-]*)+)\)/g)) {
          for (const action of group[1].split('|')) assert.ok(commandPaths.some(path => matcher.test(path) && path.split('/').includes(action)), `Missing Agent action ${action}: ${pattern}`)
        }
        checked++
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  assert.ok(checked > 50, 'coverage must inspect the actual App router, not just a hand-maintained count')
})
