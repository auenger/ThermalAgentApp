import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Server } from 'node:http'
import type { AppCommandInput, AppCommandResponse } from './agent-app-operations.js'
import { resolveAppOperation } from './app-operation-catalog.js'

/** Fixed local server target: never proxy caller URLs, headers, cookies or peer protocol messages. */
export async function dispatchAppOperation(server: Server, home: string, input: AppCommandInput, commandId: string, signal: AbortSignal): Promise<AppCommandResponse> {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Core App HTTP service is not listening')
  const { operation, path } = resolveAppOperation(input.operation, input.params, input.query)
  const origin = `http://127.0.0.1:${address.port}`
  const headers: Record<string, string> = { Origin: origin }
  const request: RequestInit & { duplex?: 'half' } = { method: operation.method, headers, signal, redirect: 'error' }
  let upload: ReturnType<typeof createReadStream> | undefined
  if (operation.file) {
    if (typeof input.filePath !== 'string' || !input.filePath) throw new Error('filePath is required for model upload')
    const info = await stat(input.filePath)
    if (!info.isFile() || !info.size || info.size > 2 * 1024 ** 3) throw new Error('Model upload requires a nonempty file of at most 2 GiB')
    headers['x-model-name'] = encodeURIComponent(basename(input.filePath))
    headers['content-length'] = String(info.size)
    headers['content-type'] = 'application/octet-stream'
    upload = createReadStream(input.filePath)
    request.body = Readable.toWeb(upload) as RequestInit['body']; request.duplex = 'half'
  } else if (operation.method !== 'GET') {
    headers['content-type'] = 'application/json'
    let body = input.body ?? {}
    if (['model.inspect', 'model.prepare', 'model.validate'].includes(input.operation) && body && typeof body === 'object' && !Array.isArray(body)) body = { requestId: input.requestId, ...body }
    request.body = JSON.stringify(body)
  }
  try {
    const response = await fetch(`${origin}${path}`, request)
    if (response.headers.get('content-type')?.includes('json')) return { status: response.status, body: await response.json() }
    if (!response.ok) return { status: response.status, body: { error: { message: (await response.text()).slice(0, 2000) } } }
    if (!response.body) return { status: response.status, body: null }
    const disposition = response.headers.get('content-disposition') ?? ''
    const encoded = /filename\*=UTF-8''([^;]+)/iu.exec(disposition)?.[1]
    let name = /filename="([^"\r\n]+)"/u.exec(disposition)?.[1] ?? 'artifact.bin'
    if (encoded) { try { name = decodeURIComponent(encoded) } catch { /* retain fallback */ } }
    const directory = join(home, 'workspace', 'agent-downloads')
    await mkdir(directory, { recursive: true })
    const extension = /^\.[a-zA-Z0-9]{1,10}$/u.test(extname(name)) ? extname(name) : '.bin'
    const target = join(directory, `${commandId}${extension}`)
    await pipeline(Readable.fromWeb(response.body), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
    return { status: response.status, body: { download: { path: target, originalName: basename(name), contentType: response.headers.get('content-type'), sizeBytes: (await stat(target)).size } } }
  } finally { upload?.destroy() }
}
