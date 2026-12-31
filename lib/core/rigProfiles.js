/**
 * rigProfiles.js —— 每套骨架的行为数据（替代散落的 key 特判）。
 *
 * 背景：canonical 动作片段（.clip.json）的目标 rig 是 bodyMale / bodyFemale（米制 + 身份 rest）。
 * ybot 是同轴约定但非 canonical 目标（可挂，提示"可能不准"）；soldier 另一套骨架——
 * Character 节点带 -90° 俯仰、Hips/UpLeg 等 7 根 bind 翻转，canonical 片段在最小重定向路径
 * 上整身趴地，所以不可挂且不进素体下拉。ch38 / ch07 是 A-Pose 骨架（绑定是 A-Pose，预设写在
 * ybot 的 local 轴空间，套上去会命中活动域修正）。这些差异此前散在 characterOptions /
 * 动画面板 / clipRegistry / 套预设里，新素体接入要逐处改、容易漏。
 *
 * 这里只放数据，代码问「这个 key 如何」：
 *   - selectable     是否进素体下拉（characterOptions → 导演台 / 扩展 UI 下拉 / hostCommands 校验同走）
 *   - canonical      baked clip 能否挂（compatible）/ 挂了要不要提示（warn + note，note 即提示文案）
 *   - idleClips      素体自带 idle 是否进动作词表（clipRegistry）
 *   - presetAxisFix  'apose' = 绑定是 A-Pose，预设会命中活动域修正（poseController 统一 clamp，不逐 key 分支）
 *   - bindFlip       文档性：Character 节点 / bind 翻转（motionClips 注释引用；运行时靠 restQuats 自适应）
 *
 * 新素体接入成本 = 加一条 RIG_PROFILES 条（不需要碰六个调用点）。
 */

export const DEFAULT_RIG = {
  selectable: true,
  canonical: { compatible: true, warn: false, note: '' },
  idleClips: true,
  presetAxisFix: null,
  bindFlip: false,
};

export const RIG_PROFILES = {
  soldier: {
    selectable: false,
    canonical: {
      compatible: false,
      warn: true,
      /* 提示文案：stage.js 与动画面板当前对 soldier / ybot 显示同一句，保持不变 */
      note: '提示：ybot / soldier 为另一套骨架，canonical 片段以男女素体为目标 rig，此套上可能不准',
    },
    idleClips: false,
    presetAxisFix: 'apose',
    bindFlip: true,
  },
  ybot: {
    canonical: {
      compatible: true,
      warn: true,
      note: '提示：ybot / soldier 为另一套骨架，canonical 片段以男女素体为目标 rig，此套上可能不准',
    },
    idleClips: false,
  },
  /* A-Pose 绑定：预设 / 原语写在 ybot local 轴空间，套上去会命中活动域修正（clampPoseLimits）。
     目前没有逐 key 的轴旋转代码，presetAxisFix 是给后续消费的元数据，避免特判再次散落。 */
  ch38: { presetAxisFix: 'apose' },
  ch07: { presetAxisFix: 'apose' },
};

/** 取某素体的配置（内置优先；未登记回默认全开） */
export function rigProfile(key) {
  const custom = RIG_PROFILES[key];
  return {
    ...DEFAULT_RIG,
    ...(custom ?? {}),
    canonical: { ...DEFAULT_RIG.canonical, ...((custom?.canonical) ?? {}) },
  };
}