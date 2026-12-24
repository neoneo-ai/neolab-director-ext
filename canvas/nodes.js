/**
 * canvas/nodes.js — 画布节点登记：导演台参考节点（纯 JS 免构建，与 pose-ext 同谱系）。
 *
 * 一型「导演台参考」：卡面是当前导演台舞台的那一帧（与内置图位同一口径 —— 坐标先归一成
 * 媒体 id 再走后端那一条口）。不铺运行腿 —— 导演台的截图在页面里导出进素材库
 * gallery/Director/，画布上摆的是结果不是任务（与 pose-ext 同口径）。
 *
 * 文案走 __NEO_EXT__.t（中文原文作 key），EN 覆盖由本模块 i18n.add 登记；
 * 卸载扩展后这一型节点回落正文面，不空屏（studio 覆盖层的降级路）。
 */
const ext = window.__NEO_EXT__

ext.i18n.add({
  '导演台参考': 'Director reference',
  '空导演台参考位：先在 3D 导演台页截一帧': 'Empty director reference: take a frame in the 3D Director Console page first',
  '导演台帧未就位': 'Director frame not ready',
  '在导演台打开': 'Open in Director',
})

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
]
