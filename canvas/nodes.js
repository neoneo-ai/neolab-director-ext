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
  '姿势': 'Pose',
  '恢复默认': 'Reset',
  '搜索姿势': 'Search poses',
  '关闭': 'Close',
  '姿势库读取中…': 'Loading pose library…',
  '没有匹配的姿势': 'No matching poses',
  '舞台未就绪': 'Stage not ready',
  '已套用姿势': 'Pose applied',
  '套用失败': 'Apply failed',
  '已恢复默认姿态': 'Pose reset',
  '恢复失败': 'Reset failed',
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

/* 姿势库索引：整份共用一次。库是全局的（宿主从数据根伺服 /pose-lib/），
   每张节点各拉一份没意义；读失败不缓存，下次开面板再试。 */
let poseIndexCache = null
async function loadPoseIndex() {
  if (poseIndexCache) return poseIndexCache
  try {
    const res = await fetch('/pose-lib/index.json')
    if (!res.ok) return null
    const json = await res.json()
    if (json && Array.isArray(json.entries)) poseIndexCache = json
    return json
  } catch {
    return null
  }
}

/** 库卡 → 场景文件地址。数据根那一份是合并库，lab 与 lib 整份都伺服在 /pose-lib/ 下 ——
 *  不按 origin 分流：分出去的 /pose-lab/ 宿主没伺服，取回的是 404。 */
function poseEntryUrl(entry) {
  return '/pose-lib/' + String((entry && entry.path) || '').replace(/^\/+/, '')
}

/* 工具进节点工具栏（studio 的 .ns-canvas-node-bar）：与停用 / 复制 / 删除同一处，不再另起一个位置。
   栏是 studio 造的、每轮 renderNodes 都重建，所以每轮补挂一次（按钮元素复用，append 即搬家）。
   render 跑在 nodeEl.append(body, bar, …) 的第一步 —— 这一刻栏还没进树，故排到微任务里补。
   按钮挂 ns-canvas-node-act：画布的控件闸认这个类（interactions.ts 的 NODE_CTL_SELECTOR），
   落上去只选中、不起拖、不 preventDefault，点得动。 */
function injectBarTools(container, entry) {
  queueMicrotask(() => {
    const nodeEl = container.parentElement
    const bar = nodeEl && nodeEl.querySelector('.ns-canvas-node-bar')
    if (!bar || !entry.barButtons) return
    for (const b of entry.barButtons) if (b.parentElement !== bar) bar.appendChild(b)
  })
}

/** 索引 → 分组列表。搜索打 label / id / 分类 / 标签；分组按索引给的顺序，命不中落 other。
 *  每次重画先清空 —— 不清的话每敲一个字都往上堆一份，越搜越多。 */
function drawPoseList(list, index, search, applyPose) {
  list.replaceChildren()
  const q = String(search.value || '').trim().toLowerCase()
  const labels = new Map((index.groups || []).map((g) => [g.key, g.label]))
  const hit = (index.entries || []).filter((e) => {
    if (!q) return true
    const hay = [e.label, e.id, (e.categories || []).join(' '), (e.tags || []).join(' ')].join(' ').toLowerCase()
    return hay.includes(q)
  })
  const note = (text) => {
    const el = document.createElement('div')
    el.style.cssText = 'color:var(--ns-muted,#888)'
    el.textContent = text
    list.append(el)
  }
  if (!hit.length) { note(ext.t('没有匹配的姿势')); return }

  const byGroup = new Map()
  for (const e of hit) {
    const key = (e.groups && e.groups[0]) || 'other'
    if (!byGroup.has(key)) byGroup.set(key, [])
    byGroup.get(key).push(e)
  }
  const order = [...(index.groups || []).map((g) => g.key), ...byGroup.keys()]
    .filter((k, i, a) => a.indexOf(k) === i)
  for (const key of order) {
    const rows = byGroup.get(key)
    if (!rows) continue
    const head = document.createElement('div')
    head.style.cssText = 'font-size:11px;color:var(--ns-muted,#888)'
    head.textContent = labels.get(key) || key
    list.append(head)
    for (const e of rows) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'ns-canvas-node-act'
      row.style.cssText = 'display:flex;width:100%;justify-content:flex-start;white-space:normal;text-align:left'
      row.textContent = e.label || e.id
      const tags = [...(e.categories || []), ...(e.tags || [])].filter(Boolean)
      if (tags.length) row.title = tags.join(' · ')
      row.addEventListener('click', () => { void applyPose(e) })
      list.append(row)
    }
  }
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
      if (cached) { scheduleStageCleanup(); injectBarTools(cached.container, cached); return cached.container }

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
      const entry = { container, stage: null, onTheme: null, barButtons: null }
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

      /* 状态条：套姿势 / 恢复默认的成败落这里，短暂可见即收。工具本身在节点工具栏上，
         这里只回报结果 —— 压在节点下沿，pointer-events 关掉，不抢角柄与接线点的落点。 */
      const flash = document.createElement('div')
      flash.style.cssText = 'position:absolute;left:8px;right:8px;bottom:8px;padding:4px 8px;border:1px solid var(--ns-border,#444);border-radius:6px;background:var(--ns-raised,#1a1a1a);color:var(--ns-fg,#ddd);font-size:11px;display:none;pointer-events:none'
      let flashTimer = 0
      const say = (text) => {
        flash.textContent = text
        flash.style.display = 'block'
        clearTimeout(flashTimer)
        flashTimer = setTimeout(() => { flash.style.display = 'none' }, 2600)
      }

      let picker = null
      /** 收面板，连带摘掉外点与 Esc 那两个监听。节点重建过的时候面板早不在树上，remove 是空操作。 */
      const closePicker = () => {
        if (!picker) return
        const p = picker
        picker = null
        p.panel.remove()
        document.removeEventListener('mousedown', p.onOutside, true)
        document.removeEventListener('keydown', p.onKey, true)
      }

      /** 舞台与素体都就绪才能套姿势 / 重置；没就绪是失败不是抛异常（与 rig() 同口径）。 */
      const stageReady = async () => {
        const stage = entry.stage
        if (!stage) throw new Error(ext.t('舞台未就绪'))
        await stage.ready
        return stage
      }

      const applyPose = async (pose) => {
        try {
          const stage = await stageReady()
          const res = await fetch(poseEntryUrl(pose))
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const out = await stage.hostCommands.dispatch('scene/apply', { file: await res.json() })
          if (!out.ok) throw new Error(out.error || ext.t('套用失败'))
          closePicker()
          say(`${ext.t('已套用姿势')}：${pose.label || pose.id}`)
        } catch (exc) {
          say(`${ext.t('套用失败')}：${exc && exc.message ? exc.message : String(exc)}`)
        }
      }

      const resetPose = async () => {
        try {
          const stage = await stageReady()
          const out = await stage.hostCommands.dispatch('scene/reset')
          if (!out.ok) throw new Error(out.error || ext.t('恢复失败'))
          say(ext.t('已恢复默认姿态'))
        } catch (exc) {
          say(`${ext.t('恢复失败')}：${exc && exc.message ? exc.message : String(exc)}`)
        }
      }

      const poseBtn = document.createElement('button')
      poseBtn.type = 'button'
      poseBtn.className = 'ns-canvas-node-act'
      poseBtn.textContent = ext.t('姿势')
      poseBtn.title = ext.t('从姿势库挑一个套上')
      poseBtn.addEventListener('click', () => {
        if (picker && picker.panel.isConnected) { closePicker(); return }
        closePicker()   // 节点重建过：旧面板已不在树上，清掉引用再开新的
        openPicker()
      })

      const resetBtn = document.createElement('button')
      resetBtn.type = 'button'
      resetBtn.className = 'ns-canvas-node-act'
      resetBtn.textContent = ext.t('恢复默认')
      resetBtn.title = ext.t('把姿态恢复到默认')
      resetBtn.addEventListener('click', () => { void resetPose() })

      entry.barButtons = [poseBtn, resetBtn]
      injectBarTools(container, entry)
      container.appendChild(flash)

      /* 选姿势面板：浮在节点右沿外头，不占节点内部 —— 节点里整张是 3D 舞台，
         铺一块面板进去等于把舞台盖死。挂到节点元素（不是 container）有两个理由：
         ① container 有 overflow:hidden，铺进去就被裁掉；节点没有，面板才出得去。
         ② 挂在 .ns-canvas-node 之下，画布的 CARET_IN_BODY 才认得里面那个搜索框 ——
            不认的话打字被当成节点快捷键（空格被吞、退格直接删节点）。
         整块挂 ns-canvas-node-act：画布的控件闸认这个类，落在里面只选中、不起拖、不
         preventDefault，行点得动、输入框拿得到焦点。
         反缩放与工具栏同一口径（--ns-canvas-inv = 1/zoom），缩到多小面板都按得中。 */
      function openPicker() {
        const nodeEl = container.parentElement
        if (!nodeEl) return
        const panel = document.createElement('div')
        panel.className = 'ns-canvas-node-act'
        panel.style.cssText = 'position:absolute;left:calc(100% + 6px);top:0;z-index:8;display:flex;flex-direction:column;gap:6px;width:260px;max-height:360px;padding:8px;background:var(--ns-raised,#1a1a1a);border:1px solid var(--ns-border,#444);border-radius:9px;box-shadow:0 2px 10px rgba(0,0,0,.45);color:var(--ns-fg,#ddd);font-size:12px;white-space:normal;cursor:default;transform:scale(var(--ns-canvas-inv,1));transform-origin:0 0'

        const head = document.createElement('div')
        head.style.cssText = 'display:flex;gap:6px;align-items:center'
        const search = document.createElement('input')
        search.type = 'search'
        search.placeholder = ext.t('搜索姿势')
        search.style.cssText = 'flex:1;min-width:0;padding:4px 6px;border:1px solid var(--ns-border,#444);border-radius:6px;background:transparent;color:inherit;font:inherit'
        const close = document.createElement('button')
        close.type = 'button'
        close.className = 'ns-canvas-node-act'
        close.textContent = ext.t('关闭')
        close.addEventListener('click', closePicker)
        head.append(search, close)

        const list = document.createElement('div')
        list.style.cssText = 'flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px'
        const busy = document.createElement('div')
        busy.style.cssText = 'color:var(--ns-muted,#888)'
        busy.textContent = ext.t('姿势库读取中…')
        list.append(busy)

        panel.append(head, list)
        nodeEl.appendChild(panel)

        /* 滚轮落在面板上：画布那一发是缩放（interactions.ts 的 wheel 挂在 stage 上），
           不拦的话在菜单里滚动等于在缩放画布。只 stopPropagation、不 preventDefault ——
           列表照常原生滚动，画布收不到这一发。 */
        panel.addEventListener('wheel', (e) => { e.stopPropagation() }, { passive: true })

        /* 外点与 Esc 收摊。落在姿势钮上的那一发放过：它自己会收（不然 mousedown 先收、
           click 再开，永远收不起来）。 */
        const onOutside = (e) => {
          const t = e.target
          if (panel.contains(t) || t === poseBtn) return
          closePicker()
        }
        const onKey = (e) => { if (e.key === 'Escape') closePicker() }
        document.addEventListener('mousedown', onOutside, true)
        document.addEventListener('keydown', onKey, true)
        picker = { panel, onOutside, onKey }

        /* 先聚焦再等库：索引几百 KB，等它回来再聚焦，弹出来那一下是没焦点的、打字落空。
           输入监听先挂上，库到了再画 —— 读取期间敲的字不丢。 */
        let loaded = null
        const draw = () => { if (loaded) drawPoseList(list, loaded, search, applyPose) }
        search.addEventListener('input', draw)
        search.focus()

        void loadPoseIndex().then((index) => {
          if (!picker || picker.panel !== panel) return   // 读的时候已经关掉，别往死面板里塞
          list.replaceChildren()
          if (!index || !Array.isArray(index.entries) || !index.entries.length) {
            const empty = document.createElement('div')
            empty.style.cssText = 'color:var(--ns-muted,#888)'
            empty.textContent = ext.t('姿势库不可用：跑一遍 scripts/sync_pose_lib.ps1 灌进数据根')
            list.append(empty)
            return
          }
          loaded = index
          draw()
        })
      }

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