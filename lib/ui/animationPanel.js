/**
 * AnimationPanel - 动画播放器面板
 */
import { createPlayer } from '../animation/index.js';

export function createAnimationPanel({ root, toast, getCharacter, onSwitchCharacter, onImportToTimeline, getOptions = null }) {
    if (!root) return null;

    root.innerHTML = getPanelHTML();
    root.appendChild(createStyles());

    const $ = (id) => root.querySelector(id);
    const statusEl = $('#animStatus');
    const charSel = $('#animCharSel');
    const fileInput = $('#animFileInput');
    const playBtn = $('#animPlayBtn');
    const pauseBtn = $('#animPauseBtn');
    const stopBtn = $('#animStopBtn');
    const speedRange = $('#animSpeedRange');
    const speedVal = $('#animSpeedVal');
    const progressBar = $('#animProgressBar');
    const progressFill = $('#animProgressFill');
    const frameVal = $('#animFrameVal');
    const totalFrames = $('#animTotalFrames');
    const currentTime = $('#animCurrentTime');
    const totalTime = $('#animTotalTime');
    const controlsEl = $('#animControls');
    const closeBtn = root.querySelector('.anim-close');
    const importBtn = $('#animImportBtn');

    let player = null;
    let isPanelOpen = false;

    /* 角色下拉走注册表口径（内置在前 + 网页导入的自定义条目标 ·本机）：
       写死四行的旧清单会漏掉标准基座（bodyMale / bodyFemale）与本机导入的素体。
       没给条目来源（getOptions）时保留 HTML 里的兜底选项，面板照常可用。 */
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
    fillCharOptions();

    function setStatus(text, type = '') {
        statusEl.textContent = text;
        statusEl.className = 'anim-status ' + type;
    }

    function setControlsEnabled(enabled) {
        playBtn.disabled = !enabled;
        pauseBtn.disabled = !enabled;
        stopBtn.disabled = !enabled;
        speedRange.disabled = !enabled;
        progressBar.style.pointerEvents = enabled ? 'auto' : 'none';
    }

    async function initPlayer(characterKey) {
        if (player) player.dispose();
        setStatus('正在加载角色 ' + characterKey + '...', 'loading');
        try {
            player = await createPlayer(root, { characterKey });
            setStatus('角色 ' + characterKey + ' 就绪，请加载动画文件', 'ready');
        } catch (e) {
            console.error(e);
            setStatus('角色加载失败: ' + e.message, 'error');
        }
    }

    async function loadAnimation(file) {
        if (!player) return;
        setStatus('正在加载动画...', 'loading');
        try {
            const url = URL.createObjectURL(file);
            await player.loadAnimation(url);
            URL.revokeObjectURL(url);
            totalFrames.textContent = player.animationData.frames.length;
            totalTime.textContent = player.getDuration().toFixed(2) + 's';
            frameVal.textContent = '0';
            currentTime.textContent = '0.00s';
            progressFill.style.width = '0%';
            setControlsEnabled(true);
            controlsEl.style.display = 'block';
            importBtn.disabled = false;
            setStatus('动画就绪: ' + player.animationData.meta.frameCount + ' 帧, ' + player.getDuration().toFixed(1) + 's', 'ready');
            player.onFrameChange = (frameIndex) => {
                frameVal.textContent = frameIndex;
                currentTime.textContent = player.getCurrentTime().toFixed(2) + 's';
                progressFill.style.width = (player.getProgress() * 100) + '%';
            };
            player.onComplete = () => console.log('动画播放完成，循环');
        } catch (e) {
            console.error(e);
            setStatus('动画加载失败: ' + e.message, 'error');
        }
    }

    charSel.addEventListener('change', async () => {
        const key = charSel.value;
        await onSwitchCharacter(key);
        await initPlayer(key);
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files[0]) loadAnimation(e.target.files[0]);
    });

    playBtn.addEventListener('click', () => player?.play());
    pauseBtn.addEventListener('click', () => player?.pause());
    stopBtn.addEventListener('click', () => player?.stop());
    speedRange.addEventListener('input', (e) => {
        const speed = parseFloat(e.target.value);
        speedVal.textContent = speed.toFixed(1);
        player?.setSpeed(speed);
    });
    progressBar.addEventListener('click', (e) => {
        if (!player || !player.animationData) return;
        const rect = progressBar.getBoundingClientRect();
        const ratio = (e.clientX - rect.left) / rect.width;
        const frame = Math.round(ratio * (player.animationData.frames.length - 1));
        player.seek(frame);
    });
    importBtn.addEventListener('click', () => {
        if (player?.animationData && onImportToTimeline) {
            onImportToTimeline(player.animationData);
        }
    });
    closeBtn.addEventListener('click', () => hide());

    function show() {
        root.classList.add('open');
        isPanelOpen = true;
        const char = getCharacter?.();
        if (char) {
            fillCharOptions(char.cfg.key);
            charSel.value = char.cfg.key;
            if (!player) initPlayer(char.cfg.key);
        }
    }
    function hide() { root.classList.remove('open'); isPanelOpen = false; }
    function refresh() {
        const char = getCharacter?.();
        if (char) {
            fillCharOptions(char.cfg.key);
            charSel.value = char.cfg.key;
        }
    }

    return { show, hide, refresh, get player() { return player; }, isOpen: () => isPanelOpen };
}

function getPanelHTML() {
    return '<div class="anim-panel">' +
        '<div class="anim-header">' +
        '<h3>动画播放器</h3>' +
        '<button class="anim-close" title="关闭面板">×</button>' +
        '</div>' +
        '<div class="anim-content">' +
        '<div class="anim-status" id="animStatus">等待加载角色…</div>' +
        '<div class="anim-section">' +
        '<label>角色选择</label>' +
        '<select id="animCharSel" title="切换角色会重新加载模型">' +
        '<option value="ybot">Y Bot</option>' +
        '<option value="soldier">Soldier</option>' +
        '<option value="man">男性素体</option>' +
        '<option value="woman">女性素体</option>' +
        '</select>' +
        '</div>' +
        '<div class="anim-section">' +
        '<label>加载动画文件 (.json)</label>' +
        '<input type="file" id="animFileInput" accept=".json" />' +
        '</div>' +
        '<div class="anim-section" id="animControls" style="display:none;">' +
        '<div class="anim-btn-row">' +
        '<button id="animPlayBtn" class="primary">▶ 播放</button>' +
        '<button id="animPauseBtn">⏸ 暂停</button>' +
        '<button id="animStopBtn">⏹ 停止</button>' +
        '</div>' +
        '<div class="anim-slider-row">' +
        '<label>速度: <span id="animSpeedVal">1.0</span>x</label>' +
        '<input type="range" id="animSpeedRange" min="0.1" max="3" step="0.1" value="1" />' +
        '</div>' +
        '<div class="anim-slider-row">' +
        '<label>进度: <span id="animFrameVal">0</span> / <span id="animTotalFrames">0</span></label>' +
        '<div class="anim-progress-bar" id="animProgressBar">' +
        '<div class="anim-progress-fill" id="animProgressFill"></div>' +
        '</div>' +
        '<div class="anim-time-row">' +
        '<span id="animCurrentTime">0.00s</span>' +
        '<span id="animTotalTime">0.00s</span>' +
        '</div>' +
        '</div>' +
        '<div class="anim-btn-row">' +
        '<button id="animImportBtn" class="primary" disabled>📥 导入到时间轴</button>' +
        '</div>' +
        '<div class="anim-info">' +
        '格式: <code>3dpose.animation/1</code><br>' +
        '来源: HMR2.0 视频推理 → SMPL24 → Mixamo 重定向' +
        '</div>' +
        '</div>' +
        '</div>' +
        '</div>';
}

function createStyles() {
    const style = document.createElement('style');
    style.textContent = '.anim-panel { font-family: -apple-system, BlinkMacSystemFont, \'Segoe UI\', sans-serif; background: #222; border-radius: 8px; overflow: hidden; color: #eee; } .anim-header { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; background: #2a2a2a; border-bottom: 1px solid #333; } .anim-header h3 { margin: 0; font-size: 13px; color: #aaa; text-transform: uppercase; letter-spacing: 0.5px; } .anim-close { background: transparent; border: none; color: #888; font-size: 18px; cursor: pointer; padding: 0 4px; line-height: 1; } .anim-close:hover { color: #fff; } .anim-content { padding: 12px; } .anim-section { margin-bottom: 16px; } .anim-section label { display: block; margin-bottom: 6px; font-size: 12px; color: #ccc; } .anim-section select, .anim-section input[type="file"] { width: 100%; padding: 8px; background: #333; border: 1px solid #444; border-radius: 4px; color: #eee; font-size: 13px; } .anim-section select:focus, .anim-section input[type="file"]:focus { outline: none; border-color: #0066cc; } .anim-btn-row { display: flex; gap: 8px; margin-bottom: 12px; } .anim-btn-row button { flex: 1; background: #333; color: #eee; border: 1px solid #444; padding: 8px 12px; border-radius: 4px; cursor: pointer; font-size: 13px; transition: all 0.15s; } .anim-btn-row button:hover { background: #444; border-color: #555; } .anim-btn-row button:active { background: #555; } .anim-btn-row button:disabled { opacity: 0.5; cursor: not-allowed; } .anim-btn-row button.primary { background: #0066cc; border-color: #0088ff; } .anim-btn-row button.primary:hover { background: #0077dd; } .anim-slider-row { margin-bottom: 12px; } .anim-slider-row label { display: flex; justify-content: space-between; align-items: center; } .anim-slider-row input[type="range"] { width: 100%; margin-top: 4px; accent-color: #0066cc; } .anim-progress-bar { height: 6px; background: #333; border-radius: 3px; overflow: hidden; margin: 8px 0; cursor: pointer; } .anim-progress-fill { height: 100%; background: #0066cc; width: 0%; transition: width 0.05s linear; } .anim-time-row { display: flex; justify-content: space-between; font-size: 11px; color: #666; } .anim-info { font-size: 11px; color: #888; margin-top: 8px; padding-top: 8px; border-top: 1px solid #333; } .anim-info code { background: #333; padding: 1px 4px; border-radius: 3px; } .anim-status { padding: 8px 12px; background: #2a2a2a; border-radius: 4px; margin-bottom: 12px; font-size: 12px; } .anim-status.loading { background: #3a3a1a; color: #ffcc00; } .anim-status.ready { background: #1a3a1a; color: #00ff88; } .anim-status.error { background: #3a1a1a; color: #ff6666; }';
    return style;
}