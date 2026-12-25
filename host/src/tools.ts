/**
 * tools.ts — agent 工具表（manifest.tools 指到它的编译产物 host/tools.js）。
 *
 * 四枚：director_scene_list（只读）/ director_scene_save / director_scene_load /
 * director_screenshot（后三枚写闸）。live 舞台在浏览器页里：存（不带 file）/ 读 / 截图
 * 都走命令桥（agent.ts 的 requestPage）—— 页未打开 = 显式拒 director_page_unavailable，
 * 不静默等。
 *
 * 错误纪律：抛 DirectorError（code 与路由逐字同源）；宿主加载器把非 AgentToolError
 * 归一成 AgentToolError（code 取所抛错的 code 位），码与审计行照常上账。
 * 写闸口径与 studio toolkit.requireWrites 同源（agent_writes !== true 显式拒）——
 * 扩展侧自己一份，扩展不 import studio 内部。
 */
import { requestPage } from './agent.js'
import { DirectorError, exportScreenshot, listShots, readShot, saveShot } from './director.js'

/** 工具吃的 svc 面（与 StudioService 结构同形；加载器 cast 成 AgentTool['run']）。 */
interface ToolSvc {
  config: { current(): Record<string, unknown> }
}

/** 写闸：agent_writes 不为 true 时写工具一律显式拒（只读工具不受此闸）。 */
function requireWrites(svc: ToolSvc): void {
  if (svc.config.current().agent_writes !== true) {
    throw new DirectorError(
      'agent_writes_disabled',
      'Agent 写闸未开：设置页把 agent_writes 打开（用户动作）后才收写工具；只读工具不受此闸',
    )
  }
}

function str(value: unknown): string {
  return value === undefined || value === null ? '' : String(value).trim()
}

export default [
  {
    name: 'director_scene_list',
    description: '导演台镜头清单（只读）：id / label / 更新时间 / 人数 / 道具数，新在前。先列再挑。',
    inputSchema: { type: 'object', properties: {} },
    run: async (): Promise<Record<string, unknown>> => listShots() as Record<string, unknown>,
  },
  {
    name: 'director_scene_save',
    description:
      '把导演台场面存成一条镜头（写闸）：file 缺省 = 序列化页上 live 舞台（导演台页须打开）；' +
      'file 给了（3dpose.scene/1 场景文件，带 subjects 数组）= 直存这份。回镜头 id。',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '镜头名（必填）' },
        note: { type: 'string', description: '备注（可空）' },
        file: { type: 'object', description: '场景文件；缺省取页上 live 舞台' },
      },
      required: ['label'],
    },
    run: async (svc: ToolSvc, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      requireWrites(svc)
      const label = str(args.label)
      if (!label) throw new DirectorError('director_bad_request', 'label 不能为空')
      let file = args.file
      if (file === undefined || file === null) {
        const res = await requestPage('scene/export', {}, 15_000)
        file = res.file
      }
      const saved = saveShot(label, file, { note: str(args.note) })
      return { ...saved, label }
    },
    auditDetail: (result: Record<string, unknown>): Record<string, unknown> => ({
      id: result.id ?? '', label: result.label ?? '', saved: true,
    }),
  },
  {
    name: 'director_scene_load',
    description:
      '载入一条镜头套上导演台（写闸；导演台页须打开）：整场替换（角色 / 姿势 / 道具 / 机位都复原），' +
      '页上 currentShot 记上这条（「送到画布」带着它回链）。回镜头与套用计数。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '镜头 id（director_scene_list 里挑）' } },
      required: ['id'],
    },
    run: async (svc: ToolSvc, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      requireWrites(svc)
      const id = str(args.id)
      if (!id) throw new DirectorError('director_bad_request', 'id 不能为空')
      const rec = readShot(id)
      const res = await requestPage('scene/apply', { file: rec.file, id, label: rec.label }, 45_000)
      return { id: str(rec.id) || id, label: str(rec.label), ...res }
    },
    auditDetail: (result: Record<string, unknown>, args: Record<string, unknown>): Record<string, unknown> => ({
      id: str(args.id), loaded: true,
    }),
  },
  {
    name: 'director_screenshot',
    description:
      '导演台当前视角截图（写闸；导演台页须打开）：按页上已选输出规格（画幅比 / 分辨率倍率）裁切，' +
      '落 gallery/Director/，回媒体坐标 {id, filename}。换构图先在页上动机位再截。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: '文件名（可空，缺省 director_shot）' } },
    },
    run: async (svc: ToolSvc, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      requireWrites(svc)
      const res = await requestPage('snapshot', {}, 15_000)
      return exportScreenshot(str(res.dataUrl), str(args.name))
    },
    auditDetail: (result: Record<string, unknown>): Record<string, unknown> => ({
      id: result.id ?? '', filename: result.filename ?? '',
    }),
  },
]