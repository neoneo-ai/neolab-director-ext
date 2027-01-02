/**
 * tools.ts — agent 工具表（manifest.tools 指到它的编译产物 host/tools.js）。
 *
 * 六枚：director_scene_list（只读）/ director_scene_save / director_scene_load /
 * director_screenshot / director_stage（写闸，director_stage 的只读动作豁免）/
 * director_scene_build（写闸；宿主腿 spawn Blender，导演台页不必打开）。
 * live 舞台在浏览器页里：摆 / 存 / 读 / 截图都走命令桥（agent.ts 的 requestPage）——
 * 页未打开 = 显式拒 director_page_unavailable，不静默等。
 *
 * director_stage 是 live 场面的通用遥控器：action = 页的动作词表 —— 库命令通道
 * （hostCommands 的 HOST_ACTIONS）+ 页级动作（机位 / 走位 / HDRI / 材质 / 人物显隐，
 * page.ts 的 PAGE_ACTIONS）。词表由页自述（action="actions" / "meta/list"），
 * 宿主不复刻 —— 与「词表住库、经出口透出」同一条纪律。
 *
 * 错误纪律：抛 DirectorError（code 与路由逐字同源）；宿主加载器把非 AgentToolError
 * 归一成 AgentToolError（code 取所抛错的 code 位），码与审计行照常上账。
 * 写闸口径与 studio toolkit.requireWrites 同源（agent_writes !== true 显式拒）——
 * 扩展侧自己一份，扩展不 import studio 内部。
 */
import { requestPage } from './agent.js'
import { DirectorError, buildScene, exportScreenshot, listShots, readShot, saveShot } from './director.js'

/** 工具吃的 svc 面（与 StudioService 结构同形；加载器 cast 成 AgentTool['run']）。 */
interface ToolSvc {
  config: { current(): Record<string, unknown> }
}

/** director_stage 的只读动作（不改场面，不受写闸）：词表与回读都在这里。 */
const STAGE_READ_ACTIONS = new Set([
  'actions', 'meta/list', 'state', 'motion/list', 'motion/find', 'motion/describe', 'motion/check',
  'preset/list', 'prop/list', 'playback/state', 'pose/list',
  'member/list', 'camera/read',
])

/** director_stage 的等待上限：动作里最重的是素体裁齐 / 脚本动画逐帧，给到 60s。 */
const STAGE_TIMEOUT_MS = 60_000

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
  {
    name: 'director_stage',
    description:
      '导演台 live 场面遥控（导演台页须打开）：先查后用 —— action="actions" 拿全清单、' +
      'action="meta/list" 拿素体 / 姿势预设 / 道具 / 外观词表（别猜键）；动作先 motion/find（q/group/source 收窄）' +
      '再 motion/describe（来源分类 + 挂载模板 + 参数口径），挂载后 motion/check 校验接管；' +
      '分发：存好的轨迹（baked/glb）只挂载不可调时长，多人 _p<i> 单挂只动一人；参数化原语可调 seconds/speed/amp；' +
      '多拍意图走 timeline/script（beats，dropped/clamped 明账）。摆场面一条链：' +
      'member/add（cast）→ 姿势二选：库条目 pose/list（q / group / gender 检索）+ pose/apply（id，只打当前素体）' +
      '或程序化预设 preset/list + preset/apply（key）→ member/move（走位 x/z/rotationY 或 dx/dz/dRot）' +
      '→ prop/add（道具）→ camera/frame（景别 factor / 俯仰 elev）→ director_screenshot 出图；' +
      '环境 look/set、hdri/set（库名）；动画 timeline/script + playback/set；' +
      '动画参考帧 anim/export（当前脚本 clip 逐帧 → gallery/Director/<name>/ 采样 ≤9 含首尾；' +
      'args：name 目录名 / label / note；回 {dir, ids, fps, seconds, sampled} —— 像素不进回包，' +
      '同写 director 交接口，生视频页自动进全参考）。' +
      '只读动作（actions / meta/list / state / motion/list / motion/find / motion/describe / motion/check / ' +
      'preset/list / prop/list / playback/state / pose/list / member/list / camera/read）不受写闸。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: '动作名（action="actions" 拿全清单）' },
        args: { type: 'object', description: '动作入参（形状逐动作；词表见 meta/list / motion/list）' },
      },
      required: ['action'],
    },
    run: async (svc: ToolSvc, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const action = str(args.action)
      if (!action) throw new DirectorError('director_bad_request', 'action 不能为空')
      if (!STAGE_READ_ACTIONS.has(action)) requireWrites(svc)
      const res = await requestPage('stage/action', { action, args: args.args ?? {} }, STAGE_TIMEOUT_MS)
      return res
    },
    auditDetail: (_result: Record<string, unknown>, args: Record<string, unknown>): Record<string, unknown> => ({
      action: str(args.action),
    }),
  },
  {
    name: 'director_scene_build',
    description:
      '一句话建景（写闸；导演台页不必打开）：给声明式 spec，宿主跑 Blender headless 建景 + 预览帧 + 导 glb 进布景库 —— ' +
      '布景面板直接拾取、可拖可旋转、摆位可进镜头。spec 同落 <name>.spec.json 留档可复改。' +
      'spec 词表（别猜，就这些）：objects[]={kind: box|cylinder|cone|sphere|plane|curtain, name?, ' +
      'pos[3]（别名 location/position/loc）, rot[3]?, size[3]（别名 scale；cylinder 用 radius/depth, ' +
      'cone 用 r1/r2/depth, sphere 用 radius, curtain 用 width/height/pleats/amp）, bevel?, ' +
      'color[3]（别名 material.baseColor）, roughness?, metallic?, emission[3]+emission_strength?, ' +
      'sheen?, transmission?, alpha?, verts?}；lights[]={kind: sun{dir[3],energy,angle,color} | ' +
      'point{pos,energy,color,radius} | spot{pos,target,energy,color,size,blend} | area{pos,target,energy,size,color}}；' +
      'camera={pos,target,lens}；world={color,strength}；fog={density,size[3],pos,color}（Vol* 盒不进 glb）。' +
      '约定：Z-up、米、表演地面 z=0。Blender headless 渲染 GPU 占用小（实测峰值利用率 ~11%），' +
      '不再开 llm_window 与生图 / 生视频协调。词表外的程序化细节（褶皱/随机填充）仍按 scene_util 写 build_*.py 进 run_scene.mjs。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '布景名（glb / png / spec 同名）' },
        spec: { type: 'object', description: '声明式场景 spec：{ objects[], lights[], camera, world, fog }' },
        samples: { type: 'number', description: 'Cycles 采样（缺省 48；headless 无 GPU，别贪）' },
        resx: { type: 'number', description: '预览帧宽（缺省 1280）' },
        resy: { type: 'number', description: '预览帧高（缺省 720）' },
      },
      required: ['name', 'spec'],
    },
    run: async (svc: ToolSvc, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      requireWrites(svc)
      const name = str(args.name)
      if (!name) throw new DirectorError('director_bad_request', 'name 不能为空')
      if (!args.spec || typeof args.spec !== 'object') {
        throw new DirectorError('director_bad_request', 'spec 必须是对象（词表见 build_spec.py）')
      }
      const num = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? v : undefined)
      const out = await buildScene(name, args.spec, {
        samples: num(args.samples), resx: num(args.resx), resy: num(args.resy),
      })
      return { ...out }
    },
    auditDetail: (result: Record<string, unknown>): Record<string, unknown> => ({
      name: result.name ?? '', built: true,
    }),
  },
]