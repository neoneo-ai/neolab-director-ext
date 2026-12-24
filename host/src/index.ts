/**
 * index.ts — 导演台扩展入口（v1 骨架）：状态 + 截图导出 + 静态伺服兜底。
 */
import { DirectorError, bindEnv, directorDir, exportDir, exportScreenshot, statusPayload } from './director.js'
import { API, serveFrom } from './director-consts.js'
import type { ExtApi, ExtReply, ExtRequest } from './contract.js'

function sendJson(reply: ExtReply, payload: unknown, status = 200): void {
  reply.status(status).type('application/json').send(payload as object)
}

function fail(reply: ExtReply, text: string, status = 400, code = 'director_bad_request'): void {
  sendJson(reply, { success: false, code, error: text }, status)
}

function jsonBody(req: ExtRequest): Record<string, unknown> {
  try {
    const body = req.body
    const text = Buffer.isBuffer(body) ? body.toString('utf8')
      : body === null || body === undefined ? '' : String(body)
    const data: unknown = JSON.parse(text)
    return (data ?? {}) as Record<string, unknown>
  } catch {
    throw new DirectorError('director_bad_request', '请求体不是 JSON')
  }
}

export default {
  apply(api: ExtApi): void {
    bindEnv(api)
    api.log.info(`director extension applied (id=${api.id}, dir=${api.dir})`)

    // 静态前缀挂兜底链：/director-dist/* → 扩展 dist/ 目录。
    api.fallback((req, reply) => {
      const url = req.url || ''
      if (!url.startsWith('/director-dist/')) return false
      const rel = url.slice('/director-dist/'.length).split('?')[0]
      try {
        const { body, type } = serveFrom('/director-dist', api.dir, rel)
        reply.type(type).send(body)
        return true
      } catch (exc) {
        fail(reply, String(exc instanceof Error ? exc.message : exc), 404, 'director_static_missing')
        return true
      }
    })

    api.http.get(`${API}/status`, (_req, reply) => {
      sendJson(reply, statusPayload())
    })

    api.http.post(`${API}/export-screenshot`, (req, reply) => {
      try {
        const body = jsonBody(req)
        const res = exportScreenshot(String(body.data ?? ''), String(body.name ?? ''))
        sendJson(reply, { success: true, ...res }, 201)
      } catch (exc) {
        if (exc instanceof DirectorError) {
          fail(reply, exc.message, exc.status, exc.code)
          return
        }
        throw exc
      }
    })
  },
}
