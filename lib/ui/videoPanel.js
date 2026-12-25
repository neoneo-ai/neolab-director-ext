/**
 * VideoPanel - 视频上传 → 动画导入面板
 */
const DEFAULT_SERVER = 'http://127.0.0.1:8765';

export function createVideoPanel({ root, toast, getCharacter, onImportToTimeline, getOptions = null }) {
  if (!root) return null;

  root.innerHTML = getPanelHTML();
  root.appendChild(createStyles());

  const $ = (id) => root.querySelector(id);
  const serverInput = $('#vpServer');
  const videoInput = $('#vpVideoInput');
  const charSel = $('#vpCharSel');
  const keyframeCb = $('#vpKeyframe');
  const fpsEl = $('#vpFps');
  const statusEl = $('#vpStatus');
  const startBtn = $('#vpStartBtn');
  const closeBtn = root.querySelector('.vp-close');
  const fileNameEl = $('#vpFileName');

  let selectedFile = null;

  /* 目标角色下拉走注册表口径（与主控件的素体下拉同源）：写死两行会漏标准基座与
     本机导入的素体；没给条目来源就保留 HTML 兜底选项。首项 = 标准男（默认基座）。 */
  function fillCharOptions(keep = null) {
    const items = getOptions?.();
    if (!items?.length) return;
    const prev = keep ?? charSel.value;
    charSel.innerHTML = '';
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = item.key;
      opt.textContent = item.custom ? `${item.label} ·本机` : item.label;
      charSel.appendChild(opt);
    }
    charSel.value = items.some((i) => i.key === prev) ? prev : items[0].key;
  }
  fillCharOptions(getCharacter?.()?.cfg?.key ?? null);

  function setStatus(text, type = '') {
    statusEl.textContent = text;
    statusEl.className = 'vp-status ' + type;
  }

  videoInput.addEventListener('change', () => {
    const file = videoInput.files[0];
    if (!file) {
      selectedFile = null;
      fileNameEl.textContent = '';
      startBtn.disabled = true;
      return;
    }
    selectedFile = file;
    fileNameEl.textContent = file.name + ' (' + (file.size / 1024 / 1024).toFixed(2) + ' MB)';
    startBtn.disabled = false;
    setStatus('已选择视频，点击「开始转换」', 'ready');
  });

  closeBtn.addEventListener('click', () => { root.style.display = 'none'; });

  startBtn.addEventListener('click', async () => {
    if (!selectedFile) return;
    const serverUrl = serverInput.value.trim() || DEFAULT_SERVER;
    const characterKey = charSel.value;
    const keyframe = keyframeCb.checked;

    startBtn.disabled = true;
    videoInput.disabled = true;
    setStatus('上传中...（HMR2 推理较慢，请耐心等待）', 'loading');

    const formData = new FormData();
    formData.append('video', selectedFile);
    formData.append('characterKey', characterKey);
    formData.append('keyframe', String(keyframe));

    try {
      const res = await fetch(serverUrl + '/api/video-to-anim', { method: 'POST', body: formData });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'HTTP ' + res.status);

      const animData = data.animation;
      const frameCount = animData.meta?.frameCount || animData.frames?.length || 0;
      const fps = animData.meta?.processedFps || 30;
      fpsEl.textContent = frameCount + ' 帧 / ' + fps + 'fps';
      setStatus('转换完成，正在导入时间轴...', 'ready');

      if (onImportToTimeline) {
        const result = await onImportToTimeline(animData);
        if (result?.ok) {
          setStatus('✅ 已导入时间轴：' + frameCount + ' 帧', 'done');
          toast('视频动画已导入时间轴');
        } else {
          setStatus('导入时间轴失败: ' + (result?.error || '未知错误'), 'error');
        }
      } else {
        setStatus('转换完成，请手动导入', 'done');
      }
    } catch (e) {
      console.error('[视频面板]', e);
      setStatus('转换失败: ' + e.message, 'error');
    } finally {
      startBtn.disabled = false;
      videoInput.disabled = false;
    }
  });

  function show() { root.style.display = 'block'; }
  function hide() { root.style.display = 'none'; }

  return { show, hide, setStatus };
}

function getPanelHTML() {
  return `<div class="vp-panel">
  <div class="vp-header">
    <h3>🎬 导入视频动画</h3>
    <button class="vp-close" title="关闭">×</button>
  </div>
  <div class="vp-content">
    <div class="vp-section">
      <label>后端服务地址</label>
      <input type="text" id="vpServer" value="${DEFAULT_SERVER}" />
    </div>
    <div class="vp-section">
      <label>选择视频文件</label>
      <input type="file" id="vpVideoInput" accept="video/*,.mp4,.avi,.mov,.mkv,.webm" />
      <div class="vp-filename" id="vpFileName"></div>
    </div>
    <div class="vp-section">
      <label>目标角色</label>
      <select id="vpCharSel">
        <option value="ybot">Y-Bot（男性）</option>
        <option value="woman">女性素体</option>
      </select>
    </div>
    <div class="vp-section vp-cb-row">
      <input type="checkbox" id="vpKeyframe" checked />
      <label for="vpKeyframe">关键帧模式（场景切换检测，加速推理）</label>
    </div>
    <button id="vpStartBtn" class="vp-primary" disabled>🚀 开始转换</button>
    <div class="vp-status" id="vpStatus">选择视频开始</div>
    <div class="vp-fps">输出: <span id="vpFps">—</span></div>
    <div class="vp-hint">
      <b>提示：</b>需先启动后端服务<br>
      <code>python scripts/video_server.py --port 8765</code>
    </div>
  </div>
</div>`;
}

function createStyles() {
  const style = document.createElement('style');
  style.textContent = `
.vp-panel { font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#222; border-radius:8px; overflow:hidden; color:#eee; }
.vp-header { display:flex; justify-content:space-between; align-items:center; padding:10px 12px; background:#2a2a2a; border-bottom:1px solid #333; }
.vp-header h3 { margin:0; font-size:13px; color:#aaa; text-transform:uppercase; letter-spacing:.5px; }
.vp-close { background:transparent; border:none; color:#888; font-size:20px; cursor:pointer; padding:0 4px; line-height:1; }
.vp-close:hover { color:#fff; }
.vp-content { padding:12px; }
.vp-section { margin-bottom:14px; }
.vp-section label { display:block; margin-bottom:5px; font-size:12px; color:#ccc; }
.vp-section input[type="text"],.vp-section select,.vp-section input[type="file"] { width:100%; padding:7px; background:#333; border:1px solid #444; border-radius:4px; color:#eee; font-size:13px; box-sizing:border-box; }
.vp-section input:focus,.vp-section select:focus { outline:none; border-color:#0066cc; }
.vp-filename { font-size:12px; color:#aaa; margin-top:4px; min-height:16px; }
.vp-cb-row { display:flex; align-items:center; gap:8px; }
.vp-cb-row input[type="checkbox"] { width:auto; margin:0; accent-color:#0066cc; }
.vp-cb-row label { margin:0!important; font-size:12px; color:#ccc; cursor:pointer; }
.vp-primary { width:100%; background:#0066cc; color:#fff; border:1px solid #0088ff; padding:10px; border-radius:4px; cursor:pointer; font-size:14px; font-weight:bold; transition:background .15s; }
.vp-primary:hover:not(:disabled) { background:#0077dd; }
.vp-primary:disabled { opacity:.4; cursor:not-allowed; }
.vp-status { margin-top:10px; font-size:12px; color:#aaa; min-height:18px; }
.vp-status.loading { color:#ffcc00; }
.vp-status.ready { color:#66ccff; }
.vp-status.done { color:#66ff99; }
.vp-status.error { color:#ff6666; }
.vp-fps { font-size:12px; color:#888; margin-top:4px; }
.vp-hint { margin-top:12px; padding:8px; background:#1a1a1a; border-radius:4px; font-size:11px; color:#888; line-height:1.5; }
.vp-hint code { color:#66ccff; font-size:11px; }
  `;
  return style;
}