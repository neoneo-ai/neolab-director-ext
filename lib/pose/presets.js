/**
 * 姿态预设库 —— 按参考图（摄影棚人偶姿势表）手工标定的关节角度。
 *
 * 数据格式：
 *   bones: { 骨骼短名: [X, Y, Z] }   局部欧拉角（度，XYZ 顺序，作用于绑定姿态）
 *   hips?: [X, Y, Z]                 整体朝向（世界轴；Y = 转身，X = 躺下）
 *   ground?: false                   默认套用后自动接地，false 表示保持原高度
 *
 * 骨骼局部轴语义（ybot / soldier 与本地导入素体共用的 Mixamo 标准骨架实测）：
 *   腿 UpLeg / Leg   X+ → 向后摆（屈髋用负值、屈膝用正值）
 *                    Z+ → 末端朝世界 +x（左腿外展、右腿内收，故右腿外展用负值）
 *   臂 Arm / ForeArm 左：Y- 向前、Z+ 向上；右：Y+ 向前、Z+ 向下（镜像）
 *   脊柱 Spine*       X+ 前倾、Y 扭转、Z+ 向世界 -x（右侧）侧屈
 *   颈 / 头           X+ 低头、Y 转头、Z+ 向右歪头
 *
 * 骨骼名用短名（LeftArm），applyPreset 用后缀匹配，因此带不带
 * mixamorig 前缀的骨架都能命中。
 */

/** @typedef {{ bones: Record<string, number[]>, label: string, group: string, hips?: number[], ground?: boolean, relaxedHands?: boolean }} Preset */

/** @type {Record<string, Preset>} */
export const PRESETS = {
  /* ── 基础 ─────────────────────────────────────────── */
  /* 基础姿态是绑定 / 校形基准：手保持摊平（不垫自然垂手，见 applyPresetShape） */
  t: { label: 'T-Pose', group: '基础', bones: {}, relaxedHands: false },

  a: {
    label: 'A-Pose',
    group: '基础',
    relaxedHands: false,
    bones: {
      LeftArm: [0, 0, -75],
      RightArm: [0, 0, 75],
      LeftForeArm: [0, 0, -15],
      RightForeArm: [0, 0, 15],
    },
  },

  /* ── 站立 ─────────────────────────────────────────── */
  stand: {
    label: '自然站姿',
    group: '站立',
    bones: {
      LeftArm: [0, -4, -82],
      RightArm: [0, 4, 82],
      LeftForeArm: [0, -10, 0],
      RightForeArm: [0, 10, 0],
      Head: [2, 0, 0],
    },
  },

  handsFront: {
    label: '双手身前交叠',
    group: '站立',
    bones: {
      LeftArm: [0, -26, -70],
      RightArm: [0, 26, 70],
      LeftForeArm: [0, -96, 16],
      RightForeArm: [0, 96, -16],
      Spine: [3, 0, 0],
      Head: [4, 0, 0],
    },
  },

  armsCrossed: {
    label: '抱臂站立',
    group: '站立',
    bones: {
      LeftArm: [-6, -46, -58],
      RightArm: [-6, 46, 58],
      LeftForeArm: [0, -112, 24],
      RightForeArm: [0, 112, -24],
      Spine: [2, 0, 0],
      Head: [2, 0, 0],
    },
  },

  handsHips: {
    label: '双手叉腰',
    group: '站立',
    bones: {
      LeftArm: [0, 16, -68],
      RightArm: [0, -16, 68],
      LeftForeArm: [0, -50, 46],
      RightForeArm: [0, 50, -46],
      Spine: [2, 0, 0],
      Head: [-2, 0, 0],
    },
  },

  handsBehind: {
    label: '双手背后',
    group: '站立',
    bones: {
      LeftArm: [0, 34, -74],
      RightArm: [0, -34, 74],
      LeftForeArm: [0, 44, 12],
      RightForeArm: [0, -44, -12],
      Spine: [-2, 0, 0],
    },
  },

  contrapposto: {
    label: '侧身站姿',
    group: '站立',
    hips: [0, 24, 0],
    bones: {
      RightUpLeg: [0, 0, -5],
      RightLeg: [14, 0, 0],
      RightFoot: [-10, 0, 0],
      LeftLeg: [4, 0, 0],
      LeftArm: [0, -8, -80],
      RightArm: [0, 8, 80],
      LeftForeArm: [0, -16, 0],
      RightForeArm: [0, 16, 0],
      Spine: [0, -8, 3],
      Head: [0, 12, 0],
    },
  },

  wave: {
    label: '举手打招呼',
    group: '站立',
    bones: {
      RightArm: [0, 10, -96],
      RightForeArm: [0, -26, -12],
      LeftArm: [0, -4, -80],
      LeftForeArm: [0, -12, 0],
      Spine: [-2, 0, -4],
      Head: [-2, 0, 5],
    },
  },

  fwd: {
    label: '双臂前平举',
    group: '站立',
    bones: {
      LeftArm: [0, -88, -8],
      RightArm: [0, 88, 8],
      LeftForeArm: [0, -8, 0],
      RightForeArm: [0, 8, 0],
    },
  },

  pointFwd: {
    label: '单手指向前方',
    group: '站立',
    bones: {
      RightArm: [0, 84, -6],
      RightForeArm: [0, 6, 0],
      LeftArm: [0, -6, -80],
      LeftForeArm: [0, -14, 0],
      Spine: [0, -10, 0],
      Head: [0, -12, 0],
    },
  },

  reachUp: {
    label: '双手上举伸展',
    group: '站立',
    bones: {
      LeftArm: [0, -6, 96],
      RightArm: [0, 6, -96],
      LeftForeArm: [0, 0, 10],
      RightForeArm: [0, 0, -10],
      Spine: [-6, 0, 0],
      Head: [-12, 0, 0],
    },
  },

  /* ── 坐姿 ─────────────────────────────────────────── */
  sit: {
    label: '坐地（腿前伸）',
    group: '坐姿',
    bones: {
      LeftUpLeg: [-88, 0, 3],
      RightUpLeg: [-88, 0, -3],
      LeftLeg: [6, 0, 0],
      RightLeg: [6, 0, 0],
      LeftFoot: [12, 0, 0],
      RightFoot: [12, 0, 0],
      LeftArm: [0, 52, -66],
      RightArm: [0, -52, 66],
      LeftForeArm: [0, 26, 0],
      RightForeArm: [0, -26, 0],
      Spine: [8, 0, 0],
    },
  },

  hugKnees: {
    label: '抱膝坐',
    group: '坐姿',
    bones: {
      LeftUpLeg: [-104, 0, 6],
      RightUpLeg: [-104, 0, -6],
      LeftLeg: [124, 0, 0],
      RightLeg: [124, 0, 0],
      LeftFoot: [24, 0, 0],
      RightFoot: [24, 0, 0],
      LeftArm: [0, -70, -28],
      RightArm: [0, 70, 28],
      LeftForeArm: [0, -62, 12],
      RightForeArm: [0, 62, -12],
      Spine: [18, 0, 0],
      Spine1: [8, 0, 0],
      Neck: [-6, 0, 0],
    },
  },

  sitChair: {
    label: '坐姿（手放膝）',
    group: '坐姿',
    bones: {
      LeftUpLeg: [-86, 0, 4],
      RightUpLeg: [-86, 0, -4],
      LeftLeg: [86, 0, 0],
      RightLeg: [86, 0, 0],
      LeftFoot: [-4, 0, 0],
      RightFoot: [-4, 0, 0],
      LeftArm: [0, -22, -70],
      RightArm: [0, 22, 70],
      LeftForeArm: [0, -40, 0],
      RightForeArm: [0, 40, 0],
      Spine: [4, 0, 0],
    },
  },

  /* ── 跪姿 ─────────────────────────────────────────── */
  kneelSit: {
    label: '跪坐（正坐）',
    group: '跪姿',
    bones: {
      LeftUpLeg: [-6, 0, 4],
      RightUpLeg: [-6, 0, -4],
      LeftLeg: [116, 0, 0],
      RightLeg: [116, 0, 0],
      LeftFoot: [48, 0, 0],
      RightFoot: [48, 0, 0],
      LeftArm: [0, -6, -78],
      RightArm: [0, 6, 78],
      LeftForeArm: [0, -18, 0],
      RightForeArm: [0, 18, 0],
      Spine: [4, 0, 0],
      Head: [4, 0, 0],
    },
  },

  kneelOne: {
    label: '单膝跪地（手扶膝）',
    group: '跪姿',
    bones: {
      RightUpLeg: [-4, 0, -6],
      RightLeg: [108, 0, 0],
      RightFoot: [46, 0, 0],
      LeftUpLeg: [-92, 0, 6],
      LeftLeg: [92, 0, 0],
      LeftFoot: [4, 0, 0],
      LeftArm: [0, -28, -56],
      LeftForeArm: [0, -56, 0],
      RightArm: [0, 10, 76],
      RightForeArm: [0, 14, 0],
      Spine: [8, 0, 0],
      Head: [-4, 0, 0],
    },
  },

  /**
   * 四肢跪撑（手膝支撑）。
   * 角度不是手调的：先用 CCD 把双手瞄准「肩正下方 · 与膝同高」反解，
   * 再取整。要点是躯干前倾到位后，T-Pose 的水平手臂会自然摆成垂直支撑，
   * 所以手臂局部角度接近 0 —— 前倾不够才会出现「手臂乱甩、手够不到地」。
   */
  crawl: {
    label: '四肢跪撑',
    group: '跪姿',
    bones: {
      Spine: [104, 0, 0],
      Spine1: [23, 0, 0],
      Spine2: [8, 0, 0],
      Neck: [-62, 0, 0],
      Head: [-14, 0, 0],
      LeftUpLeg: [5, 0, 5],
      RightUpLeg: [5, 0, -5],
      LeftLeg: [95, 0, 0],
      RightLeg: [95, 0, 0],
      LeftFoot: [-30, 0, 0],
      RightFoot: [-30, 0, 0],
      LeftArm: [34, -46, 74],
      LeftForeArm: [11, -29, 34],
      RightArm: [34, 46, -74],
      RightForeArm: [11, 29, -34],
    },
  },

  /* ── 动态 ─────────────────────────────────────────── */
  walk: {
    label: '行走',
    group: '动态',
    bones: {
      LeftUpLeg: [-28, 0, 2],
      LeftLeg: [8, 0, 0],
      LeftFoot: [-10, 0, 0],
      RightUpLeg: [20, 0, -2],
      RightLeg: [26, 0, 0],
      RightFoot: [12, 0, 0],
      LeftArm: [0, 22, -76],
      LeftForeArm: [0, -20, 0],
      RightArm: [0, 22, 76],
      RightForeArm: [0, 32, 0],
      Spine: [2, -6, 0],
      Head: [0, 6, 0],
    },
  },

  run: {
    label: '奔跑',
    group: '动态',
    bones: {
      LeftUpLeg: [-54, 0, 2],
      LeftLeg: [74, 0, 0],
      LeftFoot: [16, 0, 0],
      RightUpLeg: [34, 0, -2],
      RightLeg: [64, 0, 0],
      RightFoot: [22, 0, 0],
      LeftArm: [0, 50, -60],
      LeftForeArm: [0, -94, 0],
      RightArm: [0, 50, 60],
      RightForeArm: [0, 94, 0],
      Spine: [12, -8, 0],
      Head: [-10, 0, 0],
    },
  },

  lunge: {
    label: '弓步下蹲',
    group: '动态',
    bones: {
      LeftUpLeg: [-72, 0, 4],
      LeftLeg: [78, 0, 0],
      LeftFoot: [-6, 0, 0],
      RightUpLeg: [26, 0, -4],
      RightLeg: [86, 0, 0],
      RightFoot: [34, 0, 0],
      Spine: [10, 0, 0],
      LeftArm: [0, -58, -30],
      LeftForeArm: [0, -70, 0],
      RightArm: [0, 30, 70],
      RightForeArm: [0, 20, 0],
      Head: [-4, 0, 0],
    },
  },

  squat: {
    label: '深蹲',
    group: '动态',
    bones: {
      LeftUpLeg: [-98, 0, 10],
      RightUpLeg: [-98, 0, -10],
      LeftLeg: [112, 0, 0],
      RightLeg: [112, 0, 0],
      LeftFoot: [-26, 0, 0],
      RightFoot: [-26, 0, 0],
      LeftArm: [0, -72, -26],
      RightArm: [0, 72, 26],
      LeftForeArm: [0, -20, 0],
      RightForeArm: [0, 20, 0],
      Spine: [22, 0, 0],
      Head: [-14, 0, 0],
    },
  },

  /* ── Mixamo 姿势导入（scripts/bakePoses.mjs 转换：canonical 局部四元数 → XYZ 欧拉度）── */
  dancePoseF: {
    label: '舞蹈姿势·女',
    group: 'Mixamo',
    hips: [11.2, -23.4, 31.7],
    bones: {
      Spine: [-0.2, 3.6, -8.7],
      Spine1: [-4.8, 7.3, -13],
      Spine2: [-6, 8.4, -12.7],
      Neck: [-1.1, 23.1, 1.7],
      Head: [-0.7, 23.2, 1.4],
      LeftShoulder: [0.7, -21.2, 5.2],
      LeftArm: [-36.1, 11, 2.2],
      LeftForeArm: [-7.6, -18, -2.4],
      LeftHand: [42.9, -5.4, -10.1],
      RightShoulder: [0.4, 10.7, -37.4],
      RightArm: [-6.1, -7.1, -11],
      RightForeArm: [-7.1, 9.3, -4.1],
      RightHand: [-0.7, -7.2, 9],
      RightUpLeg: [-31, -42.4, -30.3],
      RightLeg: [-3.3, 34.1, 3.1],
      RightFoot: [54.8, 7.6, -12.2],
      RightToeBase: [-36.5, -7.2, 2.1],
      LeftUpLeg: [-90.4, 23.9, 75.5],
      LeftLeg: [131.6, 1.1, 0.1],
      LeftFoot: [59.4, -11.4, -16],
      LeftToeBase: [38.3, 0, 0],
    },
  },
};

/** key → 中文标签（兼容旧接口） */
export const PRESET_LABELS = Object.fromEntries(
  Object.entries(PRESETS).map(([key, p]) => [key, p.label]),
);

/** 按分组整理，供下拉菜单生成 optgroup */
export function presetGroups() {
  const groups = [];
  for (const [key, p] of Object.entries(PRESETS)) {
    let g = groups.find((item) => item.label === p.group);
    if (!g) {
      g = { label: p.group, items: [] };
      groups.push(g);
    }
    g.items.push({ key, label: p.label });
  }
  return groups;
}

