import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { Connect, Plugin } from 'vite'
import { proxyRequest } from '../../worker/main.js'
import { readReport, scanReports, STATION_ROOT } from './report-scanner.ts'
import { cancelBatch, getState, startBatch, type BatchConfig, type ProjectId } from './batch-runner.ts'

/** 报告中心：本地扫描 D:\检测站 下各项目产出，纯本地接口，不转发任何请求。 */
const reportsMiddleware: Connect.NextHandleFunction = async (incoming, outgoing, next) => {
  const [path, query = ''] = (incoming.url ?? '').split('?')
  const batchPaths = ['/api/batch/start', '/api/batch/status', '/api/batch/cancel']
  if (path !== '/api/reports' && path !== '/api/reports/detail' && path !== '/api/reports/save' && !batchPaths.includes(path)) return next()
  outgoing.setHeader('Cache-Control', 'no-store')
  try {
    if (path === '/api/batch/status') {
      outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      outgoing.end(JSON.stringify(getState()))
      return
    }
    if (path === '/api/batch/cancel' && incoming.method === 'POST') {
      outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      outgoing.end(JSON.stringify({ ok: cancelBatch() }))
      return
    }
    if (path === '/api/batch/start' && incoming.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as BatchConfig
      const state = await startBatch(body)
      outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      outgoing.end(JSON.stringify(state))
      return
    }
    if (path === '/api/reports/save' && incoming.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { category?: string; project?: string; filename?: string; content?: unknown }
      const category = body.category ?? '01-fingerprint'
      const project = body.project ?? 'dubias'
      const filename = body.filename ?? `检测报告-${Date.now()}.json`
      // Only accept simple path segments; no traversal, no separators.
      const safe = (value: string) => value.length > 0 && value.length < 120 && !/[\\/:*?"<>|\0]/.test(value) && !value.includes('..')
      if (!safe(category) || !safe(project) || !safe(filename) || !filename.endsWith('.json') || body.content === undefined) {
        outgoing.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
        outgoing.end(JSON.stringify({ error: '参数不合法' }))
        return
      }
      const dir = join(STATION_ROOT, '报告库', category, project)
      await mkdir(dir, { recursive: true })
      const file = join(dir, filename)
      await writeFile(file, JSON.stringify(body.content, null, 2) + '\n', 'utf8')
      outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      outgoing.end(JSON.stringify({ ok: true, file: `报告库/${category}/${project}/${filename}` }))
      return
    }
    if (path === '/api/reports/detail') {
      const id = new URLSearchParams(query).get('id') ?? ''
      const detail = await readReport(id)
      if (!detail) {
        outgoing.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
        outgoing.end(JSON.stringify({ error: '报告不存在或路径无效' }))
        return
      }
      outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      outgoing.end(JSON.stringify(detail))
      return
    }
    const result = await scanReports()
    outgoing.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    outgoing.end(JSON.stringify(result))
  } catch (e) {
    outgoing.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    outgoing.end(JSON.stringify({ error: (e as Error).message }))
  }
}

export function apiProxy(): Plugin {
  const middleware: Connect.NextHandleFunction = async (incoming, outgoing, next) => {
    if (incoming.url?.split('?')[0] !== '/api/proxy') return next()
    const controller = new AbortController()
    const abort = () => controller.abort()
    const onClose = () => { if (!outgoing.writableEnded) abort() }
    incoming.once('aborted', abort)
    outgoing.once('close', onClose)
    try {
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
      }
      const init: RequestInit & { duplex: 'half' } = {
        method: incoming.method, headers, signal: controller.signal, duplex: 'half',
      }
      if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
        init.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>
      }
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, init)
      const response = await proxyRequest(request)
      outgoing.writeHead(response.status, Object.fromEntries(response.headers))
      outgoing.flushHeaders()
      if (response.body) await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), outgoing)
      else outgoing.end()
    } catch {
      abort()
      if (!outgoing.destroyed && !outgoing.headersSent) {
        outgoing.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        outgoing.end(JSON.stringify({ error: { message: 'The local API proxy failed.' } }))
      } else outgoing.destroy()
    } finally {
      incoming.off('aborted', abort)
      outgoing.off('close', onClose)
    }
  }
  return {
    name: 'dubias-api-proxy',
    configureServer(server) { server.middlewares.use(reportsMiddleware); server.middlewares.use(middleware) },
    configurePreviewServer(server) { server.middlewares.use(reportsMiddleware); server.middlewares.use(middleware) },
  }
}
