/**
 * agent.ts — agent 工具 ↔ 导演台页的命令桥。
 *
 * agent 工具跑在宿主进程里，3D 舞台在浏览器页里 —— 中间只有 HTTP 这一条线：
 * 页每 POLL 毫秒轮询 GET /director/agent/poll 领命令（轮询本身就是心跳，宿主凭它判页存活），
 * 执行完把结果 POST 回 /director/agent/result；工具侧 requestPage() 入队等结果。
 *
 * 纪律（与仓库「不静默降级」同口径）：
 * - 页不存活（PAGE_ALIVE_MS 内没有轮询）= 显式拒 director_page_unavailable，不傻等；
 * - 入队后超时 = 显式拒 director_page_timeout，队里的条目一并收回；
 * - 页执行失败 = director_page_action_failed（页给的人读原因原样上抛）。
 */
import { DirectorError } from './director.js'

/** 页存活窗：最后一次轮询在这个窗内才算页开着（轮询间隔 ~700ms，窗给 ~6 拍的余量）。 */
export const PAGE_ALIVE_MS = 4000
/** 队列上限：工具串行跑，正常到不了这个数；溢出行只收最老的（它的等待方一起显式拒）。 */
const QUEUE_MAX = 32

export interface AgentCommand {
  id: string
  kind: string
  args: Record<string, unknown>
  createdAt: number
}

interface Waiter {
  resolve(value: Record<string, unknown>): void
  reject(exc: Error): void
  timer: ReturnType<typeof setTimeout>
}

let lastPollAt = 0
let seq = 0
const pending: AgentCommand[] = []
const waiters = new Map<string, Waiter>()

/** 页是否存活（最后一次轮询在 PAGE_ALIVE_MS 内）。 */
export function pageAlive(now = Date.now()): boolean {
  return lastPollAt > 0 && now - lastPollAt < PAGE_ALIVE_MS
}

/** 页的轮询：记心跳 + 把队列里的命令整份交走（交完队列就空）。 */
export function pollCommands(): { commands: AgentCommand[]; alive: boolean } {
  lastPollAt = Date.now()
  const commands = pending.splice(0, pending.length)
  return { commands, alive: true }
}

/** 页交回结果：兑现 / 拒掉等待中的工具。未知 id（已超时收回）给 false，不算错。 */
export function completeCommand(id: string, ok: boolean, data?: unknown, error?: string): boolean {
  const waiter = waiters.get(id)
  if (!waiter) return false
  waiters.delete(id)
  clearTimeout(waiter.timer)
  if (ok) {
    waiter.resolve((data ?? {}) as Record<string, unknown>)
  } else {
    waiter.reject(new DirectorError('director_page_action_failed', String(error ?? '页面执行失败')))
  }
  return true
}

/**
 * 工具侧：入队一条命令并等页的结果。
 * 页不存活 = 当场显式拒；超时 = 显式拒且队列条目收回（不留死账）。
 */
export async function requestPage(kind: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!pageAlive()) {
    throw new DirectorError('director_page_unavailable', '导演台页未打开：在创作板块点开「3D 导演台」，页面起来后再试', 503)
  }
  const id = `cmd_${(seq += 1)}_${Date.now().toString(36)}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiters.delete(id)
      const idx = pending.findIndex((c) => c.id === id)
      if (idx >= 0) pending.splice(idx, 1)
      reject(new DirectorError('director_page_timeout', `导演台页 ${Math.round(timeoutMs / 1000)} 秒没有回话`, 504))
    }, timeoutMs)
    waiters.set(id, { resolve, reject, timer })
    pending.push({ id, kind, args, createdAt: Date.now() })
    while (pending.length > QUEUE_MAX) {
      const oldest = pending.shift()
      if (!oldest) continue
      const stale = waiters.get(oldest.id)
      if (stale) {
        waiters.delete(oldest.id)
        clearTimeout(stale.timer)
        stale.reject(new DirectorError('director_page_timeout', '命令队列溢出，最老的命令被收走', 504))
      }
    }
  })
}

/** 测试缝：清心跳与队列（判据同进程跑，别让上一拍的存活污染下一判）。 */
export function resetAgentState(): void {
  lastPollAt = 0
  seq = 0
  pending.length = 0
  for (const waiter of waiters.values()) clearTimeout(waiter.timer)
  waiters.clear()
}