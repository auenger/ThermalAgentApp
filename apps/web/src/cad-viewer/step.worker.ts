/// <reference lib="webworker" />
import runtimeUrl from 'occt-import-js/dist/occt-import-js.js?url'
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url'
import { MAX_STEP_BYTES, TESSELLATION_OPTIONS } from './types'
import { createDisplayScene } from './display-scene'

const worker = self as unknown as DedicatedWorkerGlobalScope & { occtimportjs(options: object): Promise<{ ReadStepFile(bytes: Uint8Array, options: object): any }> }
worker.onmessage = async event => {
  try {
    const { bytes, sourceSha256 } = event.data as { bytes: Uint8Array; sourceSha256: string }
    if (!globalThis.crypto?.subtle) throw new Error('3D 预览请使用本机 App 或 localhost；当前浏览器不支持几何身份核对')
    if (bytes.byteLength > MAX_STEP_BYTES) throw new Error('预览文件超过 32 MiB 上限')
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), b => b.toString(16).padStart(2, '0')).join('')
    if (sha !== sourceSha256) throw new Error('源 CAD 身份不一致')
    worker.importScripts(runtimeUrl)
    const occt = await worker.occtimportjs({ locateFile: () => wasmUrl })
    const result = occt.ReadStepFile(bytes, TESSELLATION_OPTIONS)
    worker.postMessage({ scene: await createDisplayScene(result, sourceSha256) })
  } catch (e) { worker.postMessage({ error: (e as Error).message }) }
}
