/**
 * 宿主命令通道 —— Neo Studio 自建面板驱动本页画布的唯一入口。
 *
 * 存在的理由：宿主侧不许复刻这份 Three.js 页面（Neo Studio 前端无构建、无三方依赖，
 * 塞不进 three 与这套骨骼运行时）。控件在宿主、画布在本页，中间只有 postMessage，
 * 本文件就是那条消息的**唯一动作清单**：面板能做什么 = 这里有什么 action。
 * 页面侧入口（controller / 道具运行时 / 导出 / 素体注册表）全部由 main.js 注入的
 * runtime 现读，命令层只做参数校验与返回组装，不复写任何姿势逻辑。
 *
 * 返回形状对宿主是契约：成功 { ok: true, data }，失败 { ok: false, error }（人读的中文原因）。
 * 素体还在异步加载时执行姿势动作也是失败，不是异常 —— 桥不许把异常抛给宿主面板。
 */

import { CAMERA_KEYS, EASING_KEYS, SCRIPT_FPS, MAX_BEATS, MAX_SECONDS, MAX_PROPS_PER_BEAT, MAX_MOVE_RANGE, RELEASE_AT, frameCount, cameraAt } from '../timeline/scriptAnim.js';
import { FLIGHT_AXES, FLIGHT_DISTANCES } from '../core/propKit.js';
import { getPrimitiveReplacements } from '../motion/clipRegistry.js';

/** 面板侧导出边长上限：图组要经宿主后端落盘，2048 档留给单机 demo（data URL 过窗太大） */
export const HOST_EXPORT_MAX_SIZE = 1024;

/**
 * 逐帧取画布的共用循环 —— timeline/script{frames} 与 anim/frames 走同一条，别写第二份：
 * 先停播放（否则 rAF 会在两次 seek 之间推进播放头），逐帧 cameraAt 算镜头 +
 * applySceneFrame 把播放头与镜头落到时刻 + snapshot 取画布。帧数 = frameCount(seconds)。
 * @param {object} runtime 页面运行时入口
 * @param {Array<object>} beats normalizeScript 的产物
 * @param {number} seconds 脚本总长
 * @returns {Array<{time:number,camera:number[],target:number[],data:string}>}
 */
function collectAnimFrames(runtime, beats, seconds) {
  runtime.setPlayback?.({ playing: false });
  const view = runtime.sceneView?.() ?? { camera: [], target: [] };
  const shots = [];
  for (let i = 0; i < frameCount(seconds); i++) {
    const time = i / SCRIPT_FPS;
    const cam = cameraAt(beats, time, view);
    runtime.applySceneFrame?.(time, cam);
    const data = runtime.snapshot?.();
    if (!data) throw new Error('逐帧截图失败（画布未就绪）');
    shots.push({ time, camera: cam.position, target: cam.target, data });
  }
  return shots;
}

/** 宿主面板可用动作清单（pose:call 的 action 取值） */
export const HOST_ACTIONS = [
  'meta/list',
  'state',
  'model/set',
  'member/add',
  'member/remove',
  'posemode/set',
  'snap/set',
  'outline/set',
  'subjects/set',
  'look/set',
  'preset/list',
  'preset/apply',
  'scene/apply',
  'prop/list',
  'prop/add',
  'prop/attach',
  'prop/ground',
  'prop/remove',
  'snapshot',
  'export/images',
  'scene/reset',
  'motion/list',
  'motion/find',
  'motion/describe',
  'motion/check',
  'motion/clip',
  'playback/state',
  'playback/set',
  'timeline/script',
  'anim/frames',
];                                                    

/**
 * 建命令分发器。
 * @param {object} runtime 页面运行时入口（见 main.js 的 hostRuntime）
 * @returns {{ actions: () => string[], dispatch: (action: string, args?: object) => Promise<{ok: boolean, data?: unknown, error?: string}> }}
 */
export function createHostCommands(runtime = {}) {
  const prop = () => runtime.getPropRuntime?.() ?? null;
  const hips = () => runtime.getHips?.() ?? null;

  /** 姿势控制器：宿主可以在素体就绪前点控件，这条路必须是失败而不是抛异常 */
  const rig = () => {
    const c = runtime.getController?.();
    if (!c) throw new Error('摆姿势未就绪：素体仍在加载，稍后重试');
    return c;
  };

  const word = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  /* 动作词表合并：motion/list / find / describe 共用一份，别各写一份分叉。
     借 ajian 的「先查后用」：agent 先 find/describe 认来源与挂载口径，再 motion/clip，
     不猜 key、不把「同名近似」当成所要的动作。 */
  async function motionVocab() {
    const primitives = runtime.motions?.() ?? [];
    const glbEntries = await (runtime.glbMotions?.() ?? Promise.resolve([]));
    const replacements = getPrimitiveReplacements();
    const replacedPrimitiveKeys = new Set(Object.keys(replacements));
    const seenKeys = new Set();
    const merged = [];
    for (const m of primitives) {
      if (replacedPrimitiveKeys.has(m.key)) continue;
      seenKeys.add(m.key);
      merged.push(m);
    }
    for (const g of glbEntries) {
      if (seenKeys.has(g.key)) continue;
      seenKeys.add(g.key);
      merged.push(g);
    }
    return merged;
  }

  /* 来源分类 + 挂载模板：与 animation.ts clipArgsFor 同口径（glb/video 走 source，
     原语走 key）。多人 _p<i> 是同一视频的逐人片段，单挂只动一个成员。 */
  function describeMotion(m) {
    const multiMatch = String(m.key ?? '').match(/^(.+)_p(\d+)(?:_(hands))?(?:_glb)?$/);
    const kind = m.baked ? (m.source === 'video' ? 'baked-video' : 'baked') : m.source === 'glb' ? 'glb-native' : 'primitive';
    return {
      key: m.key, label: m.label ?? m.key, group: m.group ?? '其他',
      kind, source: m.source ?? null, character: m.character ?? null, baked: !!m.baked,
      cyclical: m.cyclical ?? m.cycle ?? null,
      duration: Number.isFinite(Number(m.duration)) ? Number(m.duration) : null,
      multi: multiMatch ? {
        base: multiMatch[1], index: Number(multiMatch[2]),
        variant: multiMatch[3] ?? null,
        note: '多人组：单挂只动当前一个成员；整组铺人需按组逐成员挂载（面板 addClipGroup 的 layout 口径，场上限 4 人）',
      } : null,
      mountArgs: (m.source === 'glb' || m.source === 'video') && m.character
        ? { source: { kind: 'glb', character: m.character, key: m.key } }
        : { key: m.key },
      params: kind === 'primitive'
        ? { seconds: '可写，缺省整周期 / 2s', speed: '0.25–3', amp: '0–1', loop: '周期原语缺省循环，单次缺省单次' }
        : { seconds: '不写（片段自带时长）', loop: '缺省按 cyclical' },
      note: kind === 'primitive'
        ? '参数化原语：可调 seconds/speed/amp，不是存好的轨迹'
        : '存好的轨迹：只挂载，不可调时长；canonical 片段挂 soldier 会朝向错乱（rigProfiles 拦截口径）',
    };
  }

  const impl = {
    /* 面板渲染要的全量元数据：下拉内容一次给齐，面板不再逐样问页面 */
    'meta/list': () => {
      const p = prop();
      return {
        models: runtime.characterOptions?.() ?? [],
        presets: runtime.presets?.() ?? [],
        props: p?.options?.() ?? [],
        formats: runtime.formats ?? [],
        views: runtime.views ?? [],
        sizes: (runtime.sizes ?? []).filter((s) => Number.isFinite(s                                                                                                                                                                                                                                            ) && s <= HOST_EXPORT_MAX_SIZE),
        bones: p?.boneListOf?.(hips()) ?? [],
        looks: runtime.looks ?? [],
        maxExportSize: HOST_EXPORT_MAX_SIZE,
      };
    },

    state: () => runtime.state?.() ?? {},

    'model/set': async ({ key } = {}) => {
      const k = word(key);
      if (!k) throw new Error('缺少素体 key');
      if (!(runtime.characterOptions?.() ?? []).some((m) => m.key === k)) {
        throw new Error(`素体不存在：${k}`);
      }
      await runtime.switchCharacter?.(k);
      return { key: k };
    },

    'member/add': async ({ key } = {}) => {
      const k = word(key);
      const known = (runtime.characterOptions?.() ?? []).some((m) => m.key === k);
      if (k && !known) throw new Error(`素体不存在：${k}`);
      await runtime.addMember?.(k ?? undefined);
      return runtime.state?.() ?? {};
    },

    'member/remove': () => {
      if (!runtime.removeMember?.()) throw new Error('场上只剩一个素体，不能删');
      return runtime.state?.() ?? {};
    },

    'posemode/set': ({ on } = {}) => {
      const c = rig();
      c.setPoseMode(!!on);
      runtime.syncUI?.();
      return { poseMode: !!c.poseMode };
    },

    'snap/set': ({ on } = {}) => {
      const c = rig();
      c.setSnap(!!on);
      runtime.syncUI?.();
      return { snap: !!c.snapEnabled };
    },

    'outline/set': ({ on } = {}) => {
      runtime.setOutline?.(!!on);
      return { outline: !!on };
    },

    'subjects/set': ({ on } = {}) => {
      runtime.setSubjects?.(!!on);
      return { subjects: !!on };
    },

    'look/set': ({ key } = {}) => {
      const k = word(key);
      if (!(runtime.looks ?? []).some((l) => l.key === k)) throw new Error(`外观不存在：${k}`);
      return { look: runtime.setLook?.(k) ?? null };
    },

    'preset/list': () => ({ presets: runtime.presets?.() ?? [] }),

    'preset/apply': ({ key } = {}) => {
      const k = word(key);
      const hit = (runtime.presets?.() ?? []).find((p) => p.key === k);
      if (!hit) throw new Error(`姿态预设不存在：${k}`);
      if (!rig().applyPreset(k)) throw new Error(`预设套用失败：当前骨架没有「${hit.label}」需要的骨骼`);
      runtime.toast?.(`已套用预设：${hit.label}`);
      return { key: k, label: hit.label };
    },

    /* 打开整场（多人 / 带道具的库卡片）：与页面工具栏「读场景」同一条路 ——
       覆盖当前场景（素体裁齐、道具先清后加、按画面左右摆开），全在 main.js 的 applySceneFile 里 */
    'scene/apply': async ({ file, opts } = {}) => {
      if (!file || typeof file !== 'object' || !Array.isArray(file.subjects)) {
        throw new Error('不是场景文件（SceneFile：要带 subjects 数组）');
      }
      if (typeof runtime.applySceneFile !== 'function') throw new Error('当前姿势包不支持整场套用');
      const r = await runtime.applySceneFile(file, opts ?? {});
      runtime.syncUI?.();
      runtime.toast?.(`已打开整场：${r.rigsApplied ?? 0} 副骨架 · ${r.propsApplied ?? 0} 个物体`);
      return r;
    },

    'prop/list': () => {
      const p = prop();
      if (!p) throw new Error('道具运行时未就绪');
      return { items: p.list(), options: p.options(), bones: p.boneListOf(hips()) };
    },

    'prop/add': async ({ key } = {}) => {
      const k = word(key);
      if (!k) throw new Error('缺少道具 key');
      const p = prop();
      if (!p) throw new Error('道具运行时未就绪');
      /* 空位摆放：素体的占地由宿主这一侧量好喂进来（道具运行时不认识人）。
         面板连点两次「添加道具」拿到的是两个格子，道具不再长在人的肚子里。 */
      const r = await p.addProp({
        propKey: k,
        hips: hips(),
        ground: true,
        place: 'free',
        avoid: runtime.characterFootprints?.() ?? [],
      });
      if (!r.ok) throw new Error(r.error);
      runtime.syncUI?.();
      return { id: r.id, label: r.label, warnings: r.warnings ?? [] };
    },

    'prop/attach': ({ id, bone } = {}) => {
      const p = prop();
      if (!p) throw new Error('道具运行时未就绪');
      const r = p.attachToBone({ id, hips: hips(), bone });
      if (!r.ok) throw new Error(r.error);
      runtime.syncUI?.();
      return { id, bone: r.bone };
    },

    'prop/ground': ({ id } = {}) => {
      const p = prop();
      if (!p) throw new Error('道具运行时未就绪');
      const r = p.groundProp(id);
      if (!r.ok) throw new Error(r.error);
      return { id, shift: r.shift };
    },

    'prop/remove': ({ id } = {}) => {
      const p = prop();
      if (!p) throw new Error('道具运行时未就绪');
      if (!p.removeProp(id)) throw new Error(`道具实例不存在：${id}`);
      runtime.syncUI?.();
      return { id };
    },

    snapshot: () => {
      const data = runtime.snapshot?.();
      if (!data) throw new Error('截图失败（画布未就绪）');
      return { data };
    },

    /* ControlNet 图组：格式与命名口径归 export/poseImage.js，宿主只挑要哪几档 */
    'export/images': ({ view = 'front', size = 512, formats = null, label = null } = {}) => {
      const views = runtime.views ?? [];
      const v = views.some((x) => x.key === view) ? view : 'front';
      const n = Math.min(Number(size) > 0 ? Number(size) : 512, HOST_EXPORT_MAX_SIZE);
      const shots = runtime.exportImages?.({ view: v, size: n });
      if (!shots) throw new Error('导出失败（画布未就绪）');
      const keys = Array.isArray(formats) && formats.length ? formats : null;
      const who = word(label) ?? 'pose';
      const files = (runtime.formats ?? [])
        .filter((f) => !keys || keys.includes(f.key))
        .filter((f) => !!shots[f.key])
        .map((f) => ({
          key: f.key,
          label: f.label,
          name: `pose_${who}_${v}_${f.suffix}.png`,
          data: shots[f.key],
        }));
      if (!files.length) throw new Error('没有可导出的格式');
      return { view: v, size: n, files };
    },

    'scene/reset': () => {
      rig().resetPose();
      runtime.syncUI?.();
      runtime.toast?.('已重置姿态');
      return { poseMode: !!rig().poseMode };
    },

    /* 动作词表：宿主把 LLM 的中文动作词解析成 source 之前先拿这份，控件也只认这份。
       合并原语词表 + clipRegistry（素体自带动画），同名原语优先。
       FBX 替代映射：效果差的原语被 Mixamo FBX 版本覆盖（wave→waving, point→pointing 等）。 */
    'motion/list': async () => {
      const merged = await motionVocab();
      return {
        motions: merged,
        cameras: CAMERA_KEYS,
        easings: EASING_KEYS,
        fps: SCRIPT_FPS,
        maxBeats: MAX_BEATS,
        maxSeconds: MAX_SECONDS,
        /* 道具通道的词表：模型只写道具 key、骨骼名与飞行枚举，坐标与四元数一律不写 */
        props: runtime.getPropRuntime?.()?.options?.() ?? [],
        bones: runtime.getPropRuntime?.()?.boneListOf?.(runtime.getHips?.() ?? null) ?? [],
        flight: FLIGHT_AXES,
        /* 射程档位带米数给提示词用：模型只挑档位名，米数由姿势工程算 */
        ranges: Object.entries(FLIGHT_DISTANCES).map(([key, meters]) => ({ key, meters })),
        maxPropsPerBeat: MAX_PROPS_PER_BEAT,
        releaseAt: RELEASE_AT,
        /* 根运动通道：模型只写目标坐标（米）与可选朝向（度），不写骨骼数值；
           不写 move 的拍原地做动作，写了的拍在拍内平移到目标 */
        move: { maxRange: MAX_MOVE_RANGE },
      };
    },

    /* 动作检索（借 ajian --find）：按 q / group / source 收窄，顶 100、默认 16，
       超顶出 truncated 明账 —— 收窄 q 或提 limit 是显式决定，不静默截断（同 pose/list 口径）。 */
    'motion/find': async ({ q = '', group = '', source = '', limit } = {}) => {
      const all = await motionVocab();
      const matched = all.filter((m) => {
        if (group && m.group !== group) return false;
        if (source && (m.source ?? null) !== source) return false;
        if (q) {
          const hay = [m.key, m.label, m.group].join(' ').toLowerCase();
          if (!hay.includes(String(q).toLowerCase())) return false;
        }
        return true;
      });
      const n = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(100, Math.floor(Number(limit))) : 16;
      const shown = matched.slice(0, n);
      return {
        total: all.length, matched: matched.length, limit: n,
        truncated: matched.length > shown.length,
        entries: shown.map((m) => ({ key: m.key, label: m.label ?? m.key, group: m.group ?? '其他', kind: describeMotion(m).kind, cyclical: m.cyclical ?? m.cycle ?? null, duration: Number.isFinite(Number(m.duration)) ? Number(m.duration) : null })),
      };
    },

    /* 单条描述（借 ajian --show/--describe）：来源分类 + 挂载模板 + 参数口径，
       挂之前先看它 —— 不把近似条目当成所要的动作。 */
    'motion/describe': async ({ key } = {}) => {
      const k = word(key);
      if (!k) throw new Error('motion/describe 要 key（motion/find 里挑）');
      const hit = (await motionVocab()).find((m) => m.key === k);
      if (!hit) throw new Error(`动作词表里没有：${k}`);
      return describeMotion(hit);
    },

    /* 挂后校验（借 ajian --check）：当前片段是否真接管、泳道是否静音、时长是否异常。
       只读 —— 不改场面。无挂载显式拒，不回空。 */
    'motion/check': () => {
      const cur = runtime.currentMotion?.() ?? null;
      if (!cur || !cur.bound || !cur.clipName) {
        throw new Error('当前没有挂载的动作片段：先 motion/clip 或 timeline/script，再 motion/check');
      }
      const warnings = [];
      if (cur.muted) warnings.push('泳道静音：骨骼不被动画驱动');
      if (!cur.hasLane) warnings.push('没有泳道：播放头与片段未绑定');
      if (Number.isFinite(Number(cur.duration)) && Number(cur.duration) < 0.3) {
        warnings.push(`时长 ${Number(cur.duration).toFixed(2)}s 异常短（<0.3s 多是姿势捕获，不是可播片段）`);
      }
      if (!Number.isFinite(Number(cur.duration))) warnings.push('片段时长读不到');
      return {
        ok: true, warnings, member: cur.key ?? null,
        clip: cur.clipName, duration: Number.isFinite(Number(cur.duration)) ? Number(cur.duration) : null,
        bound: true, hasLane: !!cur.hasLane, muted: !!cur.muted,
        playback: runtime.playback?.() ?? null,
      };
    },

    /* 动作片段：原语或素体自带动画 → 可复用 Clip 挂到当前角色并接管。
       agent 经 director_stage action="motion/clip" 驱动；动画面板同款入口。
       
       args:
         - { key, seconds?, speed?, amp?, loop? } — 原语（primitives.js）
         - { source: { kind: 'glb', character: 'ybot', key: 'walk' }, ... } — 素体动画（clipRegistry）
       
       GLB 路径：从源素体的 animations[] 取 three AnimationClip → importThreeClip → 
       单位换算（source/target unitComp ratio）→ 挂到当前角色。 */
    'motion/clip': async (args = {}) => {
      const out = await runtime.addMotionClip?.(args);
      if (!out) throw new Error('这份姿势包没有动作片段通道：同步最新构建产物');
      return out;
    },

    /* 播放通道：宿主面板没有页面那条时间轴（宿主模式下工具条与时间轴整片收起），
       播放 / 暂停 / 循环 / 跳时刻只能走这两条。姿势与道具都由各自的时刻函数现算，
       这里只动播放头与循环开关。 */
    'playback/state': () => {
      const state = runtime.playback?.();
      if (!state) throw new Error('这份姿势包没有播放通道：同步最新构建产物');
      return state;
    },

    'playback/set': ({ playing, loop, time } = {}) => {
      const state = runtime.setPlayback?.({ playing, loop, time });
      if (!state) throw new Error('这份姿势包没有播放通道：同步最新构建产物');
      return state;
    },

    /**
     * LLM 脚本 → 时间轴动画（宿主动作面板「生成动画」的唯一入口）。
     * frames=true 时连逐帧 PNG 一起回：镜头按每拍的 camera 枚举算，宿主拿去拼视频。
     * 两种档都回 playing：生成完页面就开始播（不然面板上看到的是静止的一帧）。
     */
    'timeline/script': async ({ script, name, frames = false } = {}) => {
      const applied = await runtime.scriptApply?.(script, { name: word(name) ?? undefined, frames: Boolean(frames) });
      if (!applied) throw new Error('脚本动画未套用（页面未就绪）');
      /* 根运动滑行检测（clipQa 查不到脚本根通道）：带 move 但不是 walk/run 的拍
         位移已忽略（只改朝向），显式报出来 —— 否则腿不动身体滑行却无人察觉 */
      const warnings = [];
      for (const [i, beat] of (applied.beats ?? []).entries()) {
        const drives = beat.source?.kind === 'motion' && (beat.source.key === 'walk' || beat.source.key === 'run');
        if (beat.move && !drives) {
          warnings.push(`move-on-static: 拍 ${i + 1}（${beat.source?.kind}:${beat.source?.key ?? '?'}）带 move 但不是 walk/run，位移已忽略（只改朝向）`);
        }
      }
      const playing = () => runtime.playback?.()?.isPlaying ?? false;
      if (!frames) return { ...applied, warnings, playing: playing() };
      const shots = collectAnimFrames(runtime, applied.beats, applied.seconds);
      return { ...applied, warnings, fps: SCRIPT_FPS, shots, playing: playing() };
    },

    /* 参考帧导出（动画 → 参考帧 → 生视频闭环）：对**当前脚本 clip** 的 beats 跑同一条
       逐帧循环（与 timeline/script{frames} 共用 collectAnimFrames）——动画面板按钮与
       agent anim/export 都走这一条；无脚本 clip = 显式拒，不静默回空。 */
    'anim/frames': () => {
      const anim = runtime.scriptAnim?.();
      if (!anim?.beats?.length) throw new Error('当前没有脚本动画：先在动画面板生成一段（timeline/script）');
      const shots = collectAnimFrames(runtime, anim.beats, anim.seconds);
      return { shots, fps: SCRIPT_FPS, seconds: anim.seconds };
    },
  };

  return {
    actions: () => [...HOST_ACTIONS],
    dispatch: async (action, args = {}) => {
      const fn = impl[word(action)];
      if (!fn) return { ok: false, error: `未知动作：${action}` };
      try {
        return { ok: true, data: await fn(args && typeof args === 'object' ? args : {}) };
      } catch (err) {
        return { ok: false, error: String(err?.message ?? err) };
      }
    },
  };
}
