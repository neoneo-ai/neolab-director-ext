/**
 * canvas/nodes.js — 画布节点登记（纯 JS 免构建）。
 *
 * 两型节点：
 * - director-ref 导演台参考：只读卡面（导演台截图落素材库 gallery/Director/，画布上摆的是结果不是任务）。
 * - pose-3d 3D 姿势：画布内 3D 舞台 —— 节点即姿势编辑器，取代原「3D 姿势」页（pose-ext 退役）。
 *   舞台运行时（createStage + three）在 web/stage.js（独立打包）；本模块运行时动态 import 它
 *   （懒加载：真摆姿势节点才拉，开机不付这份钱）。裸模块说明符浏览器解析不了，故必须走打包产物。
 *
 * 舞台按节点 id 缓存：画布 renderNodes 每轮 replaceChildren 重建全部节点元素，缓存容器原样复用
 * （舞台挺过重建、姿势不丢）；节点被删后容器脱离文档，微任务清理 dispose。
 *
 * 文案走 __NEO_EXT__.t（中文原文作 key），EN 覆盖由本模块 i18n.add 登记；
 * 卸载扩展后这些型节点回落正文面，不空屏（studio 覆盖层的降级路）。
 */
const ext = window.__NEO_EXT__

ext.i18n.add({
  '导演台参考': 'Director reference',
  '空导演台参考位：先在 3D 导演台页截一帧': 'Empty director reference: take a frame in the 3D Director Console page first',
  '导演台帧未就位': 'Director frame not ready',
  '在导演台打开': 'Open in Director',
  '3D 姿势': '3D Pose',
  '拖动这张节点': 'Drag this node',
  '姿势舞台加载中…': 'Loading pose stage…',
  '3D 舞台加载失败': 'Failed to load 3D stage',
})

// ---- pose-3d 舞台缓存 + 懒加载 stage 包 ----
/** nodeId → { container, stage, onTheme }。画布重建节点元素时容器原样复用，舞台不重建。 */
const stageCache = new Map()
let stageBundle = null
function loadStageBundle() {
  if (!stageBundle) stageBundle = import('../web/stage.js')
  return stageBundle
}
/** 微任务清理：节点删掉后容器脱离文档，dispose 它的舞台（renderNodes 同步结束后才跑，不误杀重建中的）。 */
function scheduleStageCleanup() {
  queueMicrotask(() => {
    for (const [id, entry] of stageCache) {
      if (!entry.container.isConnected) {
        if (entry.onTheme) window.removeEventListener('neo:theme', entry.onTheme)
        try { if (entry.stage) entry.stage.destroy() } catch (exc) { /* 已销毁或半途，忽略 */ }
        stageCache.delete(id)
      }
    }
  })
}

/* 宿主深浅 → 舞台外观。studio 把生效深浅钉在 <html data-neo-theme> 上（lib/theme.ts），
   深色是基准：画布上的姿势节点跟着走 dark 那一套，浅色才给摄影棚灰棚。
   舞台自己不盯主题 —— 导演台那套外观是用户手选的，不能被主题抢走；这一层替画布节点盯。 */
function themeLook() {
  return document.documentElement.dataset.neoTheme === 'light' ? 'studio' : 'dark'
}

export default [
  {
    type: 'director-ref',
    title: ext.t('导演台参考'),
    w: 340,
    h: 300,
    css: 'image',
    body: 'custom',
    bar: 'media',
    menu: true,
    group: 'image',
    render(node, hooks) {
      const meta = node.metadata || {}
      const raw = meta.hero || meta.path || (Array.isArray(meta.images) ? meta.images[0] : '') || ''
      const id = raw ? hooks.resolveAsset(raw) : ''
      /* 镜头信息（F14）：送生成/送到画布时把当前镜头存档带进来；卡面念出来 + 给一枚回导台的钮。 */
      const shot = meta.shot && typeof meta.shot === 'object' ? meta.shot : null
      const box = document.createElement('div')
      box.style.cssText = 'display:flex;flex-direction:column;gap:6px;width:100%;height:100%'
      if (!id) {
        // 空位照内置口径：直接回那枚居中占位，不套壳
        const empty = document.createElement('div')
        empty.className = 'ns-canvas-node-media-empty'
        empty.textContent = ext.t('空导演台参考位：先在 3D 导演台页截一帧')
        box.appendChild(empty)
        return box
      }
      const img = document.createElement('img')
      img.className = 'ns-canvas-node-img'
      img.src = `/studio/media/asset?id=${encodeURIComponent(id)}&mode=file`
      img.alt = ext.t('导演台帧未就位')
      img.draggable = false
      img.addEventListener('error', () => {
        const missing = document.createElement('div')
        missing.className = 'ns-canvas-node-media-empty'
        missing.textContent = ext.t('导演台帧未就位')
        img.replaceWith(missing)
      })
      box.appendChild(img)
      if (shot && (shot.label || shot.note)) {
        const cap = document.createElement('div')
        cap.style.cssText = 'font-size:11px;color:var(--ns-muted,#888);white-space:nowrap;overflow:hidden;text-overflow:ellipsis'
        cap.title = [shot.label, shot.note].filter(Boolean).join(' · ')
        cap.textContent = [shot.label, shot.note].filter(Boolean).join(' · ')
        box.appendChild(cap)
      }
      if (shot && shot.id) {
        const open = document.createElement('button')
        open.type = 'button'
        open.textContent = ext.t('在导演台打开')
        open.style.cssText = 'align-self:flex-start;font-size:11px;padding:2px 8px;border:1px solid var(--ns-border,#444);border-radius:6px;background:var(--ns-raised,#1a1a1a);color:var(--ns-fg,#ddd);cursor:pointer'
        open.addEventListener('click', (e) => {
          e.stopPropagation()
          location.hash = `#/director?shot=${encodeURIComponent(String(shot.id))}`
        })
        box.appendChild(open)
      }
      return box
    },
    // 不铺运行腿：导演台的截图在页面里导出进素材库，画布上摆的是结果不是任务。
  },

  {
    type: 'pose-3d',
    title: ext.t('3D 姿势'),
    w: 480,
    h: 380,
    css: 'image',
    body: 'custom',
    menu: true,
    group: 'image',
    render(node, hooks) {
      const cached = stageCache.get(node.id)
      if (cached) { scheduleStageCleanup(); return cached.container }

      const container = document.createElement('div')
      container.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#16181c'
      // 主体即 3D 舞台：在舞台上按下（转视角/摆姿势）后才吞 pointermove 的下沉 ——
      // 画布的节点拖动拿不到移动量，拖主体只转/摆 3D、不带动节点；OrbitControls 在 canvas 目标相照常收。
      // 缩放节点时指针会扫过主体，若无条件吞，window 的缩放监听收不到 → 缩小过程失效；
      // 缩放起手在角柄上、不置 engaged，缩放全程放行；engaged 随 pointerup 复位。
      // 上沿抓手起的手同样不算「在舞台上按下」：不置 engaged → pointermove 放行 → 节点拖得动。
      let engaged = false
      container.addEventListener('pointerdown', (e) => { engaged = !e.target.closest('.pose-3d-grip') })
      container.addEventListener('pointermove', (e) => { if (engaged) e.stopPropagation() })
      window.addEventListener('pointerup', () => { engaged = false })
      const entry = { container, stage: null, onTheme: null }
      stageCache.set(node.id, entry)

      /* 上沿抓手：3D 舞台铺满整张节点，节点上没有按得中的空白 —— 这一条就是拖节点的起手处。
         它不 stopPropagation：pointerdown 照常冒泡给画布（选中 + 起拖），
         起手不在舞台上 → engaged 为假 → pointermove 放行，window 那一侧收得到移动量。
         不挂 z-index：canvas 是不定位的块（画在所有定位元素之下），抓手靠 DOM 顺序就盖得住它；
         而四角尺寸柄与上沿接线点是节点后 append 的定位元素（z-index auto），按 DOM 顺序排在
         抓手之后 —— 一旦给抓手一个正 z-index，就会反过来压住那几枚，角上拉尺寸与上沿接线全被吃掉。 */
      const grip = document.createElement('div')
      grip.className = 'pose-3d-grip'
      grip.title = ext.t('拖动这张节点')
      grip.style.cssText = 'position:absolute;top:0;left:0;right:0;height:12px;cursor:grab;touch-action:none'
      grip.addEventListener('pointerenter', () => { grip.style.background = 'rgba(255,255,255,.14)' })
      grip.addEventListener('pointerleave', () => { grip.style.background = '' })
      container.appendChild(grip)

      const hint = document.createElement('div')
      hint.textContent = ext.t('姿势舞台加载中…')
      hint.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#9aa;font-size:12px;pointer-events:none'
      container.appendChild(hint)

      void loadStageBundle().then((mod) => {
        if (entry.stage || !entry.container.isConnected) return
        try {
          entry.stage = mod.createStage(entry.container, {
            ui: false,
            debug: false,
            autoStart: true,
            assetBase: '/director-models/',
            look: themeLook(),
          })
          /* 换配色跟着换：宿主派发 neo:theme（lib/theme.ts 的 applyThemeChoice）。
             舞台本身不盯主题（导演台的外观是用户手选的），这一层替画布节点盯。 */
          entry.onTheme = () => {
            try { entry.stage.applyLook(themeLook()) } catch (exc) { /* 已销毁，忽略 */ }
          }
          window.addEventListener('neo:theme', entry.onTheme)
          hint.remove()
        } catch (exc) {
          hint.textContent = `${ext.t('3D 舞台加载失败')}：${exc && exc.message ? exc.message : String(exc)}`
        }
      }).catch((exc) => {
        hint.textContent = `${ext.t('3D 舞台加载失败')}：${exc && exc.message ? exc.message : String(exc)}`
      })

      scheduleStageCleanup()
      return container
    },
    // 不铺运行腿：节点本身就是编辑器（画布内直渲 3D 舞台摆姿势）。
  },
]