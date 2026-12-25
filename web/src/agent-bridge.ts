/**
 * agent-bridge.ts — agent 命令桥的页面侧轮询器。
 *
 * 宿主的 agent 工具（host/tools.ts）经 requestPage 入队命令；这份文件是页的接收端：
 * 每 pollMs 轮询 GET /director/agent/poll 领命令（轮询即心跳，宿主凭它判页存活），
 * 逐条经 handlers 执行，结果 POST 回 /director/agent/result。
 *
 * 纪律：同一时刻只飞一发轮询（不叠发）；handler 失败收成 {ok:false, error} 回账，
 * 不把异常抛进轮询循环；stop() 在离页时调 —— 还挂着的等待方由宿主超时收回。
 */

export interface AgentBridgeCommand {
  id: string;
  kind: string;
  args?: Record<string, unknown>;
}

export type AgentBridgeHandler = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface AgentBridge {
  stop(): void;
}

/** 轮询间隔：命令到达延迟的上界；与宿主 PAGE_ALIVE_MS（4s）配 ~6 拍余量。 */
export const AGENT_POLL_MS = 700;

export function startAgentBridge(
  handlers: Record<string, AgentBridgeHandler>,
  opts?: { pollMs?: number },
): AgentBridge {
  const pollMs = opts && opts.pollMs && opts.pollMs > 0 ? opts.pollMs : AGENT_POLL_MS;
  let stopped = false;
  let inFlight = false;

  async function postResult(
    id: string,
    result: { ok: boolean; data?: Record<string, unknown>; error?: string },
  ): Promise<void> {
    try {
      await fetch("/director/agent/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...result }),
      });
    } catch { /* 宿主未就绪：这条结果丢了（工具侧超时收回），不留死账 */ }
  }

  async function tick(): Promise<void> {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const res = await fetch("/director/agent/poll");
      if (!res.ok) return;
      const data = (await res.json()) as { commands?: AgentBridgeCommand[] };
      for (const cmd of data.commands ?? []) {
        if (stopped) break;
        const handler = handlers[cmd.kind];
        if (!handler) {
          await postResult(cmd.id, { ok: false, error: `未知动作：${cmd.kind}` });
          continue;
        }
        try {
          const out = await handler(cmd.args && typeof cmd.args === "object" ? cmd.args : {});
          await postResult(cmd.id, { ok: true, data: out });
        } catch (exc) {
          await postResult(cmd.id, { ok: false, error: String(exc instanceof Error ? exc.message : exc) });
        }
      }
    } catch {
      /* 宿主未就绪：保持上一拍，等下一轮 */
    } finally {
      inFlight = false;
    }
  }

  const timer = window.setInterval(() => void tick(), pollMs);
  void tick();
  return {
    stop() {
      stopped = true;
      window.clearInterval(timer);
    },
  };
}